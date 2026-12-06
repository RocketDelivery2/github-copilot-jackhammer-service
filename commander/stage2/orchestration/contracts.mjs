import {randomUUID} from 'node:crypto';
import {exactKeys,digest} from '../src/policy.mjs';
import {uuid,sha,message,boundedText} from '../bridge/protocol.mjs';
import {syntheticHead} from '../production/exchange.mjs';
import {PILOT,requireLiveRelease} from '../production/gate.mjs';
export const RELEASE='0.8.0';
export const ROLES=Object.freeze(['commander','copilot','codex','reviewer']);
export const RESERVE=100000; // synthetic microdollars, not real pricing
export const TARIFF=Object.freeze({inputMicroPerMillion:1000000,outputMicroPerMillion:4000000,source:'SYNTHETIC_NOT_PROVIDER_PRICING'});
export const SCENARIOS=Object.freeze(['converge','false-accept','review-block','wrong-binding','unknown-event','overrun','ambiguous','timeout','wrong-action']);
export const HEX=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function limits(x={...PILOT}){if(!exactKeys(x,Object.keys(PILOT))||!Object.keys(PILOT).every(k=>Number.isSafeInteger(x[k])&&x[k]>=1&&x[k]<=PILOT[k]))throw Error('LIMIT_INVALID');return {...x};}
export function fixturePlan(x={...PILOT}){return {schema:1,release:RELEASE,mode:'OFFLINE_FIXTURE',runId:randomUUID(),limits:limits(x),reservePerCallMicro:RESERVE,tariff:{...TARIFF}};}
export function validatePlan(p){if(!exactKeys(p,['schema','release','mode','runId','limits','reservePerCallMicro','tariff'])||p.schema!==1||p.release!==RELEASE||p.mode!=='OFFLINE_FIXTURE'||!uuid(p.runId)||p.reservePerCallMicro!==RESERVE||digest(p.tariff)!==digest(TARIFF))throw Error('PLAN_INVALID');limits(p.limits);return p;}
export function roleFor(phase,iteration){if(phase==='plan'||phase==='reconcile')return 'commander';if(phase==='review')return 'reviewer';if(phase==='implement')return iteration===1?'copilot':'codex';throw Error('PHASE_INVALID');}
export function qa(value){if(!Number.isInteger(value)||value<1||value>2)throw Error('QA_INPUT');return {value,head:syntheticHead(value),test:value===2?'PASS':'FAIL'};}
export function expectedDecision(r){const accept=['review','reconcile'].includes(r.phase)&&r.value===2;return {runId:r.runId,head:r.head,iteration:r.iteration,action:accept?'ACCEPT':'INCREMENT',finding:accept?'NONE':'VALUE_NOT_READY'};}
export function validateRequest(r){if(!exactKeys(r,['schema','runId','id','sessionId','role','phase','iteration','head','value','qa','history'])||r.schema!==1||!uuid(r.runId)||!uuid(r.sessionId)||!Number.isInteger(r.iteration)||r.iteration<1||r.iteration>2||!Number.isInteger(r.value)||r.value<0||r.value>2||r.head!==syntheticHead(r.value)||r.id!==`${r.iteration}-${r.phase}`||r.role!==roleFor(r.phase,r.iteration)||!Array.isArray(r.history)||r.history.length>9)throw Error('REQUEST_INVALID');const after=['review','reconcile'].includes(r.phase);if(r.value!==(after?r.iteration:r.iteration-1)|| (after?digest(r.qa)!==digest(qa(r.value)):r.qa!==null))throw Error('REQUEST_STATE');
 const order=['plan','implement','qa','review','reconcile'];const expectedCount=(r.iteration-1)*5+order.indexOf(r.phase);if(r.history.length!==expectedCount)throw Error('HISTORY_INVALID');for(let j=0;j<r.history.length;j++){const h=r.history[j],i=Math.floor(j/5)+1,phase=order[j%5],value=['qa','review','reconcile'].includes(phase)?i:i-1;if(!exactKeys(h,['phase','role','data'])||h.phase!==phase||h.role!==(phase==='qa'?'qa':roleFor(phase,i)))throw Error('HISTORY_INVALID');if(phase==='qa'){if(digest(h.data)!==digest(qa(value)))throw Error('HISTORY_INVALID');}else{message(h.data,{runId:r.runId,head:syntheticHead(value),iteration:i});if(digest(h.data)!==digest(expectedDecision({runId:r.runId,head:syntheticHead(value),iteration:i,phase,value})))throw Error('HISTORY_INVALID');}}
 boundedText(JSON.stringify(r),16384);return r;}
export function requestFor(p,phase,i,value,history){return validateRequest({schema:1,runId:p.runId,id:`${i}-${phase}`,sessionId:randomUUID(),role:roleFor(phase,i),phase,iteration:i,head:syntheticHead(value),value,qa:['review','reconcile'].includes(phase)?qa(value):null,history:structuredClone(history)});}
export function requireDecision(reply,request){message(reply,request);if(digest(reply)!==digest(expectedDecision(request)))throw Error('EVIDENCE_CONFLICT');return reply;}
// An explicit approval is necessary in a future, independently qualified release, but never sufficient here.
export function activateLive(){requireLiveRelease();}
