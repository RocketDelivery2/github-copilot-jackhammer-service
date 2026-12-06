// Sealed, single trusted writer fixture. HMAC authority is NOT Windows operator authentication.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import {mkdirSync,readdirSync,existsSync,writeFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {digest,exactKeys} from '../src/policy.mjs';
import {requireLiveRelease} from '../production/gate.mjs';
import {readJson,publishJson,mailboxDir} from '../production/mailbox.mjs';
import {pin,runPinned,isolatedEnvironment} from '../bridge/process.mjs';
import {tokenCost} from '../bridge/budget.mjs';
import {fixturePlan,requestFor,requireDecision,qa,SCENARIOS,TARIFF} from '../orchestration/contracts.mjs';
import {decodeFixture} from '../orchestration/adapters.mjs';
import {identityMatrix,SCHEDULE,validateReserves} from './planning.mjs';
import {qualifyRuntimeBytes,bindAdmission} from './admission093.mjs';
import {createJournal,inspectJournal,recordFixture} from './journal094.mjs';
const worker=fileURLToPath(new URL('../orchestration/worker.mjs',import.meta.url));
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const fail=code=>{throw Error(code);};
function mac(key,domain,body){if(!Buffer.isBuffer(key)||key.length!==32)fail('FIXTURE_AUTHORITY_REQUIRED');return createHmac('sha256',key).update('jackhammer:096:'+domain+'\0').update(digest(body)).digest('hex');}
function signed(key,domain,body){return {body,tag:mac(key,domain,body)};}
function verify(key,domain,record){if(!exactKeys(record,['body','tag'])||!hex(record.tag)||!timingSafeEqual(Buffer.from(record.tag,'hex'),Buffer.from(mac(key,domain,record.body),'hex')))fail('AUTHENTICATION_FAILED');return record.body;}
function checkPin(p){if(!p||digest(pin(p.file))!==digest(p))fail('SUPERVISOR_PIN_DRIFT');return p;}
function admissionFor(evidence,inputs){identityMatrix(evidence?.identities);if(!hex(evidence.manifestHash)||!hex(evidence.qualificationHash))fail('DEPLOYMENT_PINS_REQUIRED');if(!exactKeys(inputs,['codex','copilot']))fail('RUNTIME_INPUTS_REQUIRED');const runtimes=Object.fromEntries(['codex','copilot'].map(role=>{const r=inputs[role];return [role,qualifyRuntimeBytes(r.root,role+'.exe',r.pins)];}));return {admission:bindAdmission(evidence,runtimes),identities:evidence.identities,credentialBoundary:'SYNTHETIC_ONLY_NO_VAULT_ACCESS',publisherQualified:false,loadedDependenciesQualified:false};}
export function prepareBroker({evidence,inputs,releaseHash,node,helper=null,reserves,scenario='converge',workerTimeout=5000},now=Date.now()){
 if(!hex(releaseHash)||!Number.isSafeInteger(now)||now<0||!SCENARIOS.includes(scenario)||!Number.isInteger(workerTimeout)||workerTimeout<1||workerTimeout>5000)fail('BROKER_PLAN_INVALID');
 validateReserves(reserves);checkPin(node);if(node.file!==pin(process.execPath).file)fail('NODE_PIN_REQUIRED');if(process.platform==='win32'&&!helper)fail('JOB_HELPER_REQUIRED');if(helper)checkPin(helper);
 return {schema:1,mode:'SEALED_FIXTURE',runId:randomUUID(),createdMs:now,expiresMs:now+900000,releaseHash,bindings:admissionFor(evidence,inputs),node,helper,worker:pin(worker),reserves:{...reserves},scenario,workerTimeout,liveExecution:'SEALED'};
}
export function approveFixture(plan,key,now=Date.now()){return signed(key,'activation',{planDigest:digest(plan),runId:plan.runId,issuedMs:now,mode:'FIXTURE_ONLY'});}
function checkActivation(plan,approval,key,now){const a=verify(key,'activation',approval);if(!exactKeys(plan,['schema','mode','runId','createdMs','expiresMs','releaseHash','bindings','node','helper','worker','reserves','scenario','workerTimeout','liveExecution'])||!hex(plan.releaseHash)||!Number.isSafeInteger(plan.createdMs)||plan.createdMs<0||!Number.isSafeInteger(plan.expiresMs)||!exactKeys(a,['planDigest','runId','issuedMs','mode'])||a.mode!=='FIXTURE_ONLY'||a.planDigest!==digest(plan)||a.runId!==plan.runId||!uuid(plan.runId)||!Number.isSafeInteger(a.issuedMs)||!Number.isSafeInteger(now)||a.issuedMs<plan.createdMs||a.issuedMs>now||now>=plan.expiresMs||plan.expiresMs-plan.createdMs!==900000||plan.schema!==1||plan.mode!=='SEALED_FIXTURE'||plan.liveExecution!=='SEALED')fail('ACTIVATION_INVALID');}
function auditPath(dir,n){return path.join(dir,'audit',String(n).padStart(3,'0')+'.json');}
function publicState(s){return {head:s.head,completed:s.completed,held:s.held,spent:s.spent,records:s.records,active:s.active,terminal:s.terminal};}
// Read-only authenticated recovery; no resume, settlement, or credential API.
export function recoverBroker(dir,key,expectedHead=null){
 mailboxDir(dir);const activation=readJson(path.join(dir,'activation.json'));const {plan,approval}=activation;const a=verify(key,'activation',approval);if(a.planDigest!==digest(plan)||a.runId!==plan.runId||path.basename(dir)!==plan.runId)fail('ACTIVATION_BINDING');
 const journal=path.join(dir,'accounting',digest(plan));const state=inspectJournal(journal);const jp=readJson(path.join(journal,'plan.json'));if(jp.binding!==digest(plan.bindings)||digest(jp.reserves)!==digest(plan.reserves))fail('AUDIT_JOURNAL_BINDING');const audit=mailboxDir(path.join(dir,'audit'));let previous=digest(activation),last=null,seq=0;
 for(const name of readdirSync(audit).sort()){if(name!==String(++seq).padStart(3,'0')+'.json'||seq>19)fail('AUDIT_SEQUENCE');const r=readJson(auditPath(dir,seq));const b=verify(key,'checkpoint',r);if(!exactKeys(b,['sequence','previous','kind','state','detail'])||b.sequence!==seq||b.previous!==previous||!['START','RESERVE','SETTLE','UNKNOWN','FINISH'].includes(b.kind)||last?.kind==='FINISH')fail('AUDIT_CHAIN');if(b.kind==='START'&&seq!==1||seq===1&&b.kind!=='START')fail('AUDIT_CHAIN');const n=b.state.records;if(!Number.isInteger(n)||n<0||n>state.records)fail('AUDIT_JOURNAL_DRIFT');const record=readJson(path.join(journal,n===0?'plan.json':String(n).padStart(3,'0')+'.json'));if(digest(record)!==b.state.head||digest(b.state)!==digest(publicState(inspectJournal(journal,n))))fail('AUDIT_JOURNAL_DRIFT');
 // Each authenticated checkpoint must describe the exact historical journal prefix,
 // not just its head. START/FINISH do not advance accounting; other events advance once.
 if(b.kind==='START'){if(n!==0||b.detail!=='SEALED_FIXTURE')fail('AUDIT_TRANSITION');}
 else if(b.kind==='FINISH'){if(!last||n!==last.state.records)fail('AUDIT_TRANSITION');}
 else if(!last||n!==last.state.records+1||record.kind!==b.kind)fail('AUDIT_TRANSITION');
 if(b.kind==='RESERVE'||b.kind==='SETTLE'){
 const index=b.kind==='RESERVE'?b.state.completed:b.state.completed-1;
 if(!Number.isInteger(index)||index<0||index>=8)fail('AUDIT_DISPATCH_INDEX');
 const id=`${Math.floor(index/4)+1}-${['plan','implement','review','reconcile'][index%4]}`;
 const file=path.join(dir,'messages',id+(b.kind==='RESERVE'?'.request.json':'.reply.json'));
 // Reservation is deliberately published before the request. Missing request after a crash is blocked, not replayed.
 if(digest(readJson(file))!==b.detail)fail('AUDIT_MESSAGE_DRIFT');
 }previous=digest(r);last=b;}
 if(expectedHead!==null&&(!hex(expectedHead)||previous!==expectedHead))fail('RECOVERY_HEAD_DRIFT');
 if(!last||digest(last.state)!==digest(publicState(state)))return {status:'QUARANTINED_UNCHECKPOINTED_NO_REPLAY',...publicState(state),auditHead:previous,liveExecution:'SEALED',actualApiCalls:0};
 return {...publicState(state),auditHead:previous,status:last.kind==='FINISH'&&last.detail==='COMPLETE'&&state.completed===8&&!state.active?'COMPLETE_NO_REPLAY':'QUARANTINED_NO_REPLAY',liveExecution:'SEALED',actualApiCalls:0};
}
export async function executeBroker({root,plan,approval,key,evidence,inputs}){
 mailboxDir(root);checkActivation(plan,approval,key,Date.now());validateReserves(plan.reserves);if(!SCENARIOS.includes(plan.scenario)||!Number.isInteger(plan.workerTimeout)||plan.workerTimeout<1||plan.workerTimeout>5000||digest(admissionFor(evidence,inputs))!==digest(plan.bindings))fail('BROKER_BINDING_DRIFT');
 checkPin(plan.node);if(plan.node.file!==pin(process.execPath).file)fail('NODE_PIN_REQUIRED');if(process.platform==='win32'&&!plan.helper)fail('JOB_HELPER_REQUIRED');if(plan.helper)checkPin(plan.helper);if(digest(pin(worker))!==digest(plan.worker))fail('WORKER_DRIFT');
 const dir=path.join(root,plan.runId);mkdirSync(dir,{mode:0o700});const activation={plan,approval};publishJson(path.join(dir,'activation.json'),activation);for(const name of ['audit','accounting','workspace','messages'])mkdirSync(path.join(dir,name),{mode:0o700});
 const journal=createJournal(path.join(dir,'accounting'),digest(plan),digest(plan.bindings),plan.reserves);let seq=0,previous=digest(activation),attempts=0,confirmed=0;const history=[],fixture={...fixturePlan(),runId:plan.runId};const started=performance.now();
 const checkpoint=(kind,detail)=>{const b={sequence:++seq,previous,kind,state:publicState(inspectJournal(journal)),detail};const r=signed(key,'checkpoint',b);publishJson(auditPath(dir,seq),r);previous=digest(r);};
 checkpoint('START','SEALED_FIXTURE');
 const remaining=()=>{const ms=Math.floor(Math.min(600000-(performance.now()-started),plan.expiresMs-Date.now()));if(ms<1||existsSync(path.join(dir,'stop.json')))fail('BROKER_STOP_OR_DEADLINE');return Math.min(ms,plan.workerTimeout);};
 const phase=async(name,i,value)=>{remaining();if(digest(pin(worker))!==digest(plan.worker))fail('WORKER_DRIFT');const req=requestFor(fixture,name,i,value,history),s=inspectJournal(journal);if(SCHEDULE[s.completed]!==req.role)fail('DISPATCH_ORDER');recordFixture(journal,'RESERVE',plan.reserves[req.role]);publishJson(path.join(dir,'messages',req.id+'.request.json'),req);checkpoint('RESERVE',digest(req));const workspace=path.join(dir,'workspace');const timeout=remaining();attempts++;const p=await runPinned(plan.node,[worker,plan.scenario],{cwd:workspace,env:isolatedEnvironment(workspace),input:JSON.stringify(req),timeout,helper:plan.helper??undefined});if(p.terminationConfirmed===true)confirmed++;if(p.status!=='PASS'||p.terminationConfirmed!==true)fail(p.terminationConfirmed===true?'FIXTURE_WORKER_FAILED':'TERMINATION_UNKNOWN');remaining();const envelope=JSON.parse(p.stdout),decoded=decodeFixture(envelope,req);publishJson(path.join(dir,'messages',req.id+'.reply.json'),envelope);const cost=req.role==='copilot'?decoded.usage.microdollars:tokenCost(decoded.usage,TARIFF);if(!Number.isSafeInteger(cost)||cost<0||cost>plan.reserves[req.role])fail('BUDGET_OVERRUN');recordFixture(journal,'SETTLE',cost);checkpoint('SETTLE',digest(envelope));remaining();const reply=requireDecision(decoded.reply,req);history.push({phase:name,role:req.role,data:reply});};
 let outcome='COMPLETE';try{for(let i=1;i<=2;i++){await phase('plan',i,i-1);await phase('implement',i,i-1);history.push({phase:'qa',role:'qa',data:qa(i)});await phase('review',i,i);await phase('reconcile',i,i);}remaining();}catch(e){outcome=/^[A-Z_]{1,64}$/.test(e.message)?e.message:'FIXTURE_OUTCOME_UNKNOWN';const s=inspectJournal(journal);if(s.active&&!s.terminal){recordFixture(journal,'UNKNOWN',s.held);checkpoint('UNKNOWN',outcome);}}
 checkpoint('FINISH',outcome);const recovered=recoverBroker(dir,key,previous);const result={schema:1,runId:plan.runId,status:outcome==='COMPLETE'?'V096_OFFLINE_BROKER_COMPLETE':'V096_OFFLINE_BROKER_BLOCKED',reason:outcome,completed:recovered.completed,held:recovered.held,spent:recovered.spent,attempts,terminationConfirmed:confirmed,auditHead:previous,actualApiCalls:0,liveExecution:'SEALED',recovery:recovered.status};publishJson(path.join(dir,'completion096.json'),result);writeFileSync(path.join(dir,'dashboard096.html'),`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><title>Sealed broker</title><h1>${result.status}</h1><p>${result.completed}/8 settled; ${result.held} reserved; ${result.spent} synthetic microdollars.</p><p>${confirmed}/${attempts} terminations confirmed. ${result.recovery}. Live execution SEALED.</p>`,{flag:'wx'});return result;
}
export function executeLiveBroker(){requireLiveRelease();}
export function decryptLiveCredential(){requireLiveRelease();}
