import { randomUUID } from 'node:crypto';
import { exactKeys,digest } from '../src/policy.mjs';
// Release seal, not a config setting. There is intentionally no runtime override.
export function requireLiveRelease(){throw Error('LIVE_EXECUTION_DISABLED_V060');}
export const PILOT=Object.freeze({maxIterations:2,maxDurationMs:600000,proposedBudgetCents:100});
export const CONTEXT_VERSION='0.6.0';
export const sid=x=>typeof x==='string'&&/^S-1-5-21-\d{1,10}-\d{1,10}-\d{1,10}-\d{1,10}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const integer=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
export function validateLimits(l){if(!exactKeys(l,Object.keys(PILOT))||!Object.keys(PILOT).every(k=>integer(l[k],1,PILOT[k])))throw Error('PILOT_LIMIT');return {...l};}
export function validateIdentities(i){if(!exactKeys(i,['operator','commander','copilot'])||!Object.values(i).every(sid)||new Set(Object.values(i)).size!==3)throw Error('IDENTITY_SEPARATION_REQUIRED');return {...i};}
export function validateTariff(t){if(!exactKeys(t,['inputMicroPerMillion','outputMicroPerMillion','source'])||!integer(t.inputMicroPerMillion,1,1000000000)||!integer(t.outputMicroPerMillion,1,1000000000)||typeof t.source!=='string'||t.source.length<1||t.source.length>256||/[\r\n\x00-\x1f]/.test(t.source))throw Error('TARIFF_REQUIRED');return {...t};}
export function validatePlan(p){if(!exactKeys(p,['schema','mode','runId','expiresUtc','limits','contextDigest','bindingsDigest','identities','commanderModel','copilotModel','openaiTariff','openaiReserveMicro','copilotCredits'])||p.schema!==1||p.mode!=='SYNTHETIC_READ_ONLY'||!uuid(p.runId)||!hex(p.contextDigest)||!hex(p.bindingsDigest)||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(p.expiresUtc)||!Number.isFinite(Date.parse(p.expiresUtc))||new Date(p.expiresUtc).toISOString()!==p.expiresUtc)throw Error('PLAN_INVALID');validateLimits(p.limits);validateIdentities(p.identities);validateTariff(p.openaiTariff);if(![p.commanderModel,p.copilotModel].every(x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,100}$/.test(x)&&x!=='auto'&&x!=='REPLACE_ME')||!integer(p.openaiReserveMicro,1,p.limits.proposedBudgetCents*10000)||!integer(p.copilotCredits,1,p.limits.proposedBudgetCents))throw Error('PLAN_INVALID');if((2*p.openaiReserveMicro+p.copilotCredits*10000)*p.limits.maxIterations>p.limits.proposedBudgetCents*10000)throw Error('PLAN_RESERVATIONS_EXCEED_LIMIT');return p;}
export function newPlan(config,now=Date.now()){return validatePlan({...config,schema:1,mode:'SYNTHETIC_READ_ONLY',runId:randomUUID(),expiresUtc:new Date(now+900000).toISOString()});}
export function approvalPhrase(p){return 'AUTHORIZE SYNTHETIC READ ONLY '+p.runId+' '+digest(validatePlan(p));}
export function validateApproval(p,a,now=Date.now()){validatePlan(p);if(!Number.isSafeInteger(now)||!exactKeys(a,['schema','runId','planDigest','phrase','operatorSid','approvedUtc'])||a.schema!==1||a.runId!==p.runId||a.planDigest!==digest(p)||a.phrase!==approvalPhrase(p)||a.operatorSid!==p.identities.operator||typeof a.approvedUtc!=='string'||!Number.isFinite(Date.parse(a.approvedUtc))||new Date(a.approvedUtc).toISOString()!==a.approvedUtc||Date.parse(a.approvedUtc)>now||now>=Date.parse(p.expiresUtc)||Date.parse(p.expiresUtc)-now>900000||Date.parse(p.expiresUtc)-Date.parse(a.approvedUtc)>900000)throw Error('APPROVAL_INVALID_OR_EXPIRED');return true;}
// The phrase binds bytes/intent, not authentication. Windows ACL/SID validation is separate.
