import {spawnSync} from 'node:child_process';
import {mkdtempSync,realpathSync,lstatSync,writeFileSync,readFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {boundedLimits,exactKeys,digest} from '../src/policy.mjs';
import {createLedger,verifyLedger,exclusiveJson} from '../src/ledger.mjs';
const worker=fileURLToPath(new URL('./worker.mjs',import.meta.url));
const sha=s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s);
export function parseEvents(raw,a){
 if(typeof raw!=='string'||Buffer.byteLength(raw)>65536)throw Error('EVENT_LIMIT');
 const e=raw.trim().split(/\r?\n/).map(x=>JSON.parse(x));
 if(e.length!==3||e[0].type!=='thread.started'||e[1].type!=='item.completed'||e[1].item?.type!=='agent_message'||e[2].type!=='turn.completed')throw Error('EVENT_SEQUENCE');
 const r=JSON.parse(e[1].item.text),u=e[2].usage;
 if(!exactKeys(r,['head','iteration','changedFiles'])||r.head!==a.head||r.iteration!==a.iteration||JSON.stringify(r.changedFiles)!=='["value.txt"]'||!exactKeys(u,['input_tokens','output_tokens'])||!Object.values(u).every(x=>Number.isSafeInteger(x)&&x>=0))throw Error('INVALID_EVIDENCE');
 return {report:r,usage:u};
}
// No network transport is reachable. Simulated Responses envelope is bounded and validated.
export function simulatedCommander(a,raw=JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(a)}]}]})){
 if(Buffer.byteLength(raw)>65536)throw Error('RESPONSE_LIMIT');
 const r=JSON.parse(raw);if(r.status!=='completed'||r.output?.length!==1||r.output[0].type!=='message'||r.output[0].content?.length!==1||r.output[0].content[0].type!=='output_text')throw Error('RESPONSE_INVALID');
 const p=JSON.parse(r.output[0].content[0].text);if(digest(p)!==digest(a))throw Error('PLAN_DRIFT');return p;
}
export function reserve(total,cents,limit){if(![total,cents,limit].every(Number.isSafeInteger)||total<0||cents<1||limit>1000||total+cents>limit)throw Error('BUDGET_LIMIT');return total+cents;}
export function runFixture({git,output,limits:requested={},clock=()=>performance.now()}){
 const limits=boundedLimits(requested), start=clock();let last=start,spent=0,iterations=0,head=null;
 if(!Number.isFinite(start)||!path.isAbsolute(output))throw Error('INVALID_RUN_INPUT');
 if(!path.isAbsolute(git)||!lstatSync(git).isFile()||lstatSync(git).isSymbolicLink())throw Error('GIT_PATH');
 const root=mkdtempSync(path.join(realpathSync(tmpdir()),'jh-stage3-')), repo=path.join(root,'repo'),home=path.join(root,'home');mkdirSync(repo);mkdirSync(home);
 const env={PATH:path.dirname(git)+path.delimiter+path.dirname(process.execPath),HOME:home,USERPROFILE:home,TEMP:root,TMP:root,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:path.join(home,'empty'),GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',GIT_CONFIG_COUNT:'0',LC_ALL:'C'};
 if(process.platform==='win32')for(const k of ['SystemRoot','WINDIR'])if(process.env[k])env[k]=process.env[k];
 const ledger=createLedger(output);ledger.append('RUN_STARTED',{mode:'LOCAL_FIXTURE_ONLY',limits,root});
 const remaining=()=>{const n=clock();if(!Number.isFinite(n)||n<last)throw Error('CLOCK_INVALID');last=n;const ms=limits.maxDurationMs-(n-start);if(ms<1)throw Error('TIME_LIMIT');return Math.min(10000,Math.floor(ms));};
 const run=(exe,args,input='',allowFail=false)=>{const r=spawnSync(exe,args,{cwd:repo,env,input,encoding:'utf8',timeout:remaining(),maxBuffer:65536,windowsHide:true,shell:false});if(r.error||r.signal||r.status===null)throw Error('PROCESS_TERMINATION_UNKNOWN');remaining();if(r.status!==0&&!allowFail)throw Error('PROCESS_FAILED');return {status:r.status,stdout:r.stdout};};
 const g=(...args)=>run(git,['-c','core.hooksPath='+path.join(home,'no-hooks'),'-c','commit.gpgsign=false','-c','core.autocrlf=false',...args]).stdout.trim();
 const finish=(status,reason)=>{const result={mode:'LOCAL_FIXTURE_ONLY',status,reason,iterations,projectedCents:spent,actualApiCalls:0,actualApiCents:0,head,root,liveQualification:'NOT_PERFORMED',publication:'NOT_AUTHORIZED',merge:'NOT_AUTHORIZED',nextCycle:'NOT_AUTHORIZED'};ledger.append('RUN_FINISHED',result);exclusiveJson(path.join(output,'summary.json'),result);return result;};
 try{
 g('init','--template=','--object-format=sha1');g('config','user.name','Fixture');g('config','user.email','fixture@example.invalid');writeFileSync(path.join(repo,'value.txt'),'0\n');g('add','--','value.txt');g('commit','-m','fixture');head=g('rev-parse','HEAD');if(!sha(head))throw Error('INVALID_HEAD');
 for(let i=1;i<=limits.maxIterations;i++){
 remaining();spent=reserve(spent,125,limits.proposedBudgetCents);iterations=i;ledger.append('BUDGET_RESERVED',{iteration:i,projectedCents:spent});
 const a=simulatedCommander({head,iteration:i});ledger.append('PLAN',a);
 const result=parseEvents(run(process.execPath,[worker,'implement'],JSON.stringify(a)).stdout,a);
 if(g('rev-parse','HEAD')!==head||g('status','--porcelain=v1','--untracked-files=all')!=='M value.txt')throw Error('SCOPE_OR_PIN_DRIFT');
 g('add','--','value.txt');g('commit','-m','fixture correction '+i);head=g('rev-parse','HEAD');if(!sha(head)||g('diff-tree','--no-commit-id','--name-only','-r',head)!=='value.txt')throw Error('SCOPE_OR_PIN_DRIFT');
 ledger.append('IMPLEMENTATION',{candidate:head,...result});
 const qa={candidate:head};for(const task of ['test','build','lint'])qa[task]=run(process.execPath,[worker,task],'',true).status===0?'PASS':'FAIL';ledger.append('QA',qa);
 // Separate deterministic fixture reviewer, not an independent AI reviewer.
 const review={candidate:head,findings:readFileSync(path.join(repo,'value.txt'),'utf8')==='2\n'?[]:['VALUE_NOT_READY'],simulated:true};ledger.append('REVIEW',review);
 if(g('rev-parse','HEAD')!==head||g('status','--porcelain=v1','--untracked-files=all')!=='')throw Error('POST_QA_DRIFT');remaining();
 if(Object.values(qa).slice(1).every(x=>x==='PASS')&&!review.findings.length)return finish('FIXTURE_PASS','LOCAL_FIXTURE_ACCEPTANCE_ONLY');
 if(!review.findings.length)throw Error('UNEXPLAINED_QA_FAILURE');ledger.append('CORRECTION_REQUIRED',{candidate:head,findings:review.findings});
 }return finish('BLOCKED','ITERATION_LIMIT');
 }catch(e){return finish('BLOCKED',String(e.message).match(/^[A-Z_]+$/)?e.message:'LOCAL_EXECUTION_ERROR');}
}
export {verifyLedger};
