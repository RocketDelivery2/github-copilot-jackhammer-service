// Offline-only activation admission. No provider or credential API is reachable here.
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {mkdirSync,existsSync} from 'node:fs';
import {exactKeys,digest} from '../src/policy.mjs';
import {PILOT,requireLiveRelease} from '../production/gate.mjs';
import {publishJson} from '../production/mailbox.mjs';
import {safeDir,appendLedger} from '../orchestration/controller.mjs';
import {identityMatrix,SCHEDULE,validateReserves,PilotAccounting} from './planning.mjs';
const roles=['commander','copilot','codex','reviewer'];
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const fail=x=>{throw Error(x);};
export function validateRehearsalPlan(p){
 if(!exactKeys(p,['schema','mode','runId','releaseHash','deploymentManifestHash','qualificationHash','identities','reserves','createdMs','expiresMs','limits'])||p.schema!==1||p.mode!=='OFFLINE_ACTIVATION_REHEARSAL'||!uuid(p.runId)||![p.releaseHash,p.deploymentManifestHash,p.qualificationHash].every(hex)||!integer(p.createdMs)||!integer(p.expiresMs)||p.expiresMs-p.createdMs!==900000||digest(p.limits)!==digest(PILOT))fail('PLAN_INVALID');
 identityMatrix(p.identities);validateReserves(p.reserves);return p;
}
export function newRehearsalPlan(bindings,now=Date.now()){
 if(!exactKeys(bindings,['releaseHash','deploymentManifestHash','qualificationHash','identities','reserves']))fail('BINDINGS_INVALID');
 return validateRehearsalPlan({schema:1,mode:'OFFLINE_ACTIVATION_REHEARSAL',runId:randomUUID(),...bindings,createdMs:now,expiresMs:now+900000,limits:{...PILOT}});
}
export function rehearsalPhrase(p){return 'REHEARSE JH091 '+digest(validateRehearsalPlan(p)).slice(0,24);}
export function makeRehearsalReceipt(p,phrase,operatorSid,now=Date.now()){
 validateRehearsalPlan(p);if(phrase!==rehearsalPhrase(p)||operatorSid!==p.identities.operator||!integer(now)||now<p.createdMs||now>=p.expiresMs)fail('APPROVAL_INVALID');
 return {schema:1,mode:'OFFLINE_REHEARSAL_ONLY',runId:p.runId,planDigest:digest(p),operatorSid,approvedMs:now,phrase};
}
export function validateReceipt(p,r,now){if(!exactKeys(r,['schema','mode','runId','planDigest','operatorSid','approvedMs','phrase'])||r.schema!==1||r.mode!=='OFFLINE_REHEARSAL_ONLY'||r.runId!==p.runId||r.planDigest!==digest(p)||r.operatorSid!==p.identities.operator||r.phrase!==rehearsalPhrase(p)||!integer(r.approvedMs)||!integer(now)||r.approvedMs<p.createdMs||r.approvedMs>now||now>=p.expiresMs)fail('APPROVAL_INVALID');return r;}
// Claim directory is derived from the run id, not supplied by a model. Exclusive, no resume.
export async function rehearse(root,p,r,{wall=()=>Date.now(),clock=()=>performance.now(),scenario='success'}={}){
 validateRehearsalPlan(p);validateReceipt(p,r,wall());if(!['success','unknown','overrun','stop'].includes(scenario))fail('SCENARIO_INVALID');safeDir(root);
 const dir=path.join(root,p.runId);mkdirSync(dir,{mode:0o700});publishJson(path.join(dir,'claim.json'),{schema:1,planDigest:digest(p),receiptDigest:digest(r),mode:r.mode});
 const append=appendLedger(dir),accounting=new PilotAccounting(p.reserves);let attempts=0,start=clock(),last=start;let status='BLOCKED',reason='UNKNOWN';
 const check=()=>{const n=clock(),w=wall();if(!Number.isFinite(n)||!Number.isFinite(last)||n<last||!integer(w)||w<r.approvedMs)fail('CLOCK_INVALID');last=n;if(n-start>=p.limits.maxDurationMs||w>=p.expiresMs)fail('TIME_LIMIT');if(existsSync(path.join(dir,'stop.json')))fail('OPERATOR_STOP');};
 try{append('REHEARSAL_CLAIMED',{runId:p.runId,receiptDigest:digest(r),actualApiCalls:0});for(const role of SCHEDULE){check();const id=`dispatch-${attempts+1}`,reserve=accounting.reserve(id,role);append('RESERVED',{id,role,reserve});check();append('DISPATCH_INTENT',{id,role,mode:'FIXTURE_ONLY'});attempts++;
 if(scenario==='unknown'&&attempts===2)fail('PROVIDER_OUTCOME_UNKNOWN');if(scenario==='stop'&&attempts===2)fail('OPERATOR_STOP');
 const micro=scenario==='overrun'&&attempts===2?reserve+1:1;const usage=role==='copilot'?{microdollars:micro}:{input:micro,output:0};append('USAGE_OBSERVED',{id,usage});const cost=accounting.settle(id,usage,{inputMicroPerMillion:1000000,outputMicroPerMillion:1000000});append('SETTLED',{id,cost});check();}
 status='ACTIVATION_REHEARSAL_PASS';reason='SYNTHETIC_ONLY';}catch(e){accounting.ambiguous();reason=/^[A-Z_]{1,80}$/.test(e.message)?e.message:'REHEARSAL_UNKNOWN';}
 const result={schema:1,status,reason,runId:p.runId,attempts,accounting:accounting.snapshot(),actualApiCalls:0,actualSpendingMicro:0,liveExecution:'SEALED',recovery:'NO_AUTOMATIC_REPLAY'};append('FINISHED',result);publishJson(path.join(dir,'result.json'),result);return result;
}
export function activateLive(){requireLiveRelease();}
