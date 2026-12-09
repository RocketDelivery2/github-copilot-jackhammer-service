import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,lstatSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {boundedLimits,exactKeys,digest,FIXTURE} from '../src/policy.mjs';
import {createLedger,exclusiveJson,verifyLedger} from '../src/ledger.mjs';
import {Budget,tokenCost} from './budget.mjs';
import {pin,runPinned,isolatedEnvironment} from './process.mjs';
import {message,response,responseBody,copilotEvents,sha,MAX_BYTES,INSTRUCTIONS,PROJECT_CONTEXT} from './protocol.mjs';
import {loopbackPost} from './http.mjs';
const worker=fileURLToPath(new URL('./fixture-worker.mjs',import.meta.url));
const rates={inputMicroPerMillion:1000000,outputMicroPerMillion:4000000}; // synthetic, not a tariff
export function fixtureUsage(file,sessionId){const st=lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>4096)throw Error('USAGE_UNKNOWN');const u=JSON.parse(readFileSync(file,'utf8'));if(!exactKeys(u,['sessionId','credits'])||u.sessionId!==sessionId||!Number.isSafeInteger(u.credits)||u.credits<0||u.credits>1000)throw Error('USAGE_UNKNOWN');return u.credits*10000;}
function fixtureServer(){return http.createServer((req,res)=>{if(req.method!=='POST'||req.url!=='/v1/responses'||req.headers.authorization){res.writeHead(400);res.end();return;}let n=0,chunks=[];req.on('data',c=>{n+=c.length;if(n>MAX_BYTES)req.destroy();else chunks.push(c);});req.on('end',()=>{try{const b=JSON.parse(Buffer.concat(chunks)),{assignment:a,history,role}=JSON.parse(b.input);const last=history.at(-1);let action='INCREMENT',finding='VALUE_NOT_READY';if(role==='reviewer'||a.phase==='reconcile'){if(last?.role!==(role==='reviewer'?'qa':'review'))throw Error('HISTORY');const qa=role==='reviewer'?last.data:last.data.qa;if(qa.candidate!==a.head)throw Error('PIN');if(qa.test==='PASS'&&qa.build==='PASS'&&qa.lint==='PASS'&&(role==='reviewer'||last.data.reply.action==='ACCEPT')){action='ACCEPT';finding='NONE';}}else if(a.iteration>1&&last?.role!=='commander_reconcile')throw Error('HISTORY');const reply=message({runId:a.runId,head:a.head,iteration:a.iteration,action,finding},a);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:JSON.stringify(reply)}]}],usage:{input_tokens:100,output_tokens:50}}));}catch{res.writeHead(400);res.end();}});});}
export async function runBridge({git,output,helper,limits:requested={},scenario='converge'}={}){
 const limits=boundedLimits(requested);if(!path.isAbsolute(output)||!['converge','never-pass','ambiguous','wrong-pin'].includes(scenario))throw Error('RUN_INPUT');const gpin=pin(git),npin=pin(process.execPath),hpin=helper?pin(helper):undefined;
 const runId=randomUUID(),sessionId=randomUUID(),ledger=createLedger(output),budget=new Budget(limits.proposedBudgetCents),start=performance.now();let head=null,iterations=0,root=null,server=null,terminal=false;const history=[];
 ledger.append('RUN_STARTED',{mode:'OFFLINE_BRIDGE_ONLY',runId,sessionId,limits,fixture:FIXTURE,scenario,contextVersion:'0.5.0',contextDigest:digest({instructions:INSTRUCTIONS,context:PROJECT_CONTEXT}),rates:'SYNTHETIC_ONLY'});
 const remaining=()=>{const ms=Math.floor(limits.maxDurationMs-(performance.now()-start));if(ms<1)throw Error('TIME_LIMIT');return Math.min(ms,10000);};
 const finish=(status,reason)=>{const result={mode:'OFFLINE_BRIDGE_ONLY',status,reason,runId,sessionId,iterations,head,root,simulatedMicrodollars:budget.total,unsettledReservations:budget.pending.size,actualApiCalls:0,actualApiCents:0,liveQualification:'NOT_PERFORMED',publication:'NOT_AUTHORIZED',merge:'NOT_AUTHORIZED',nextCycle:'NOT_AUTHORIZED',workspaceDisposition:'PRESERVED_NO_AUTOMATIC_CLEANUP'};ledger.append('RUN_FINISHED',result);terminal=true;exclusiveJson(path.join(output,'summary.json'),result);return result;};
 const record=(role,data)=>{history.push({role,data});ledger.append('MESSAGE',{role,data});};
 const admission=(id,micro)=>{remaining();budget.reserve(id,micro);ledger.append('DISPATCH_RESERVED',{id,micro});};
 const settlement=(id,micro)=>{budget.settle(id,micro);ledger.append('DISPATCH_SETTLED',{id,micro});};
 try{
  root=mkdtempSync(path.join(realpathSync(tmpdir()),'jh-bridge-'));const repo=path.join(root,'repo'),home=path.join(root,'home');mkdirSync(repo);mkdirSync(home);const env=isolatedEnvironment(home);env.PATH=path.dirname(gpin.file)+path.delimiter+path.dirname(npin.file);ledger.append('WORKSPACE',{root,git:gpin,node:npin,helper:hpin||null});
  const run=async(p,args,input='',allowFail=false)=>{const r=await runPinned(p,args,{cwd:repo,env,input,timeout:remaining(),helper:hpin});remaining();if(r.terminationConfirmed!==true)throw Error('TERMINATION_UNKNOWN');if(r.status==='BLOCKED'||(!allowFail&&r.status!=='PASS'))throw Error('PROCESS_FAILED');return r;};
  const g=async(...args)=>(await run(gpin,['-c','core.hooksPath='+path.join(home,'no-hooks'),'-c','commit.gpgsign=false','-c','core.autocrlf=false',...args])).stdout.trim();
  await g('init','--template=','--object-format=sha1');await g('config','user.name','Bridge Fixture');await g('config','user.email','fixture@example.invalid');writeFileSync(path.join(repo,'value.txt'),'0\n',{flag:'wx'});await g('add','--','value.txt');await g('commit','-m','fixture baseline');head=await g('rev-parse','HEAD');if(!sha(head))throw Error('PIN_DRIFT');
  server=fixtureServer();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const port=server.address().port;
  const api=async(a,role,label)=>{const id=`${a.iteration}:${label}`;admission(id,100000);const body=responseBody(a,history,'fixture-model',role);const r=response(await loopbackPost(port,body,remaining()),a);remaining();settlement(id,tokenCost(r.usage,rates));return r.reply;};
  for(let i=1;i<=limits.maxIterations;i++){
   iterations=i;const a={runId,head,iteration:i,phase:'plan'};if(await g('rev-parse','HEAD')!==head||await g('status','--porcelain=v1','--untracked-files=all')!=='')throw Error('PIN_DRIFT');
   const plan=await api(a,'commander','plan');record('commander',plan);if(plan.action!=='INCREMENT')throw Error('PLAN_BLOCKED');
   const id=`${i}:copilot`,usageFile=path.join(root,`usage-${i}.json`);admission(id,100000);if(scenario==='ambiguous')throw Error('COPILOT_OUTCOME_UNKNOWN');
   const result=await run(npin,[worker,'copilot',sessionId,usageFile],JSON.stringify({assignment:a,decision:plan,history}));const reply=copilotEvents(result.stdout,a,sessionId);settlement(id,fixtureUsage(usageFile,sessionId));record('copilot',reply);if(reply.action!=='INCREMENT')throw Error('PLAN_BLOCKED');
   if(await g('rev-parse','HEAD')!==head||await g('status','--porcelain=v1','--untracked-files=all')!=='')throw Error('PIN_DRIFT');
   // Controller applies only this fixed, bounded synthetic operation; no model-supplied paths or commands.
   const target=path.join(repo,'value.txt');if(!lstatSync(target).isFile()||lstatSync(target).isSymbolicLink())throw Error('SCOPE_DRIFT');writeFileSync(target,scenario==='never-pass'?'1\n':`${Math.min(i,2)}\n`);if(await g('status','--porcelain=v1','--untracked-files=all')!=='M value.txt')throw Error('NO_PROGRESS');await g('add','--','value.txt');await g('commit','-m','fixture '+i);const old=head;head=await g('rev-parse','HEAD');if(!sha(head)||await g('rev-parse','HEAD^')!==old||await g('diff-tree','--no-commit-id','--name-only','-r',head)!=='value.txt')throw Error('SCOPE_DRIFT');
   const qa={candidate:head};for(const t of ['test','build','lint'])qa[t]=(await run(npin,[worker,t],'',true)).status==='PASS'?'PASS':'FAIL';record('qa',qa);
   const reviewAssignment={runId,head:scenario==='wrong-pin'?old:head,iteration:i,phase:'review'};const review=await api(reviewAssignment,'reviewer','review');record('review',{qa,reply:review});
   const reconcile=await api({runId,head,iteration:i,phase:'reconcile'},'commander','reconcile');record('commander_reconcile',reconcile);
   if(await g('rev-parse','HEAD')!==head||await g('status','--porcelain=v1','--untracked-files=all')!=='')throw Error('PIN_DRIFT');remaining();
   const passed=['test','build','lint'].every(t=>qa[t]==='PASS')&&review.action==='ACCEPT'&&review.finding==='NONE'&&reconcile.action==='ACCEPT'&&reconcile.finding==='NONE';if(passed)return finish('BRIDGE_FIXTURE_PASS','SIMULATED_AGENTS_REAL_LOCAL_QA');if(review.action==='ACCEPT'||reconcile.action!=='INCREMENT'||reconcile.finding!=='VALUE_NOT_READY')throw Error('EVIDENCE_CONFLICT');
  }return finish('BLOCKED','ITERATION_LIMIT');
 }catch(e){if(terminal)throw e;return finish('BLOCKED',/^[A-Z_]+$/.test(e.message)?e.message:'BRIDGE_ERROR');}finally{if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}}
}
export function inspectRecovery(dir){const v=verifyLedger(dir);return {...v,recovery:v.complete&&!v.terminal.unsettledReservations&&v.terminal.status!=='BLOCKED'?'TERMINAL_NO_REPLAY':'QUARANTINED_NO_REPLAY'};}
