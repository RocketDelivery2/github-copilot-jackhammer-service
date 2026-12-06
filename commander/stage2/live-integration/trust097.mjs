// Sealed broker trust boundary. The caller must protect the independent authority store.
import path from 'node:path';
import {createPublicKey,createPrivateKey,sign,verify,createHash} from 'node:crypto';
import {mkdirSync,openSync,fsyncSync,closeSync,writeFileSync,existsSync,readdirSync} from 'node:fs';
import {digest,exactKeys} from '../src/policy.mjs';
import {mailboxDir,publishJson,readJson} from '../production/mailbox.mjs';
import {approveFixture,executeBroker,recoverBroker} from './broker096.mjs';
import {requireLiveRelease} from '../production/gate.mjs';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const fail=x=>{throw Error(x);};
const bytes=(domain,body)=>Buffer.from('jackhammer:097:'+domain+'\0'+digest(body),'utf8');
function publicKey(pem){if(typeof pem!=='string'||pem.length>1024)fail('AUTHORITY_KEY_INVALID');const k=createPublicKey(pem);if(k.asymmetricKeyType!=='ed25519')fail('AUTHORITY_KEY_INVALID');return k;}
export function authorityPin(pem){return createHash('sha256').update(publicKey(pem).export({type:'spki',format:'der'})).digest('hex');}
function checkedKey(pem,pin){if(!hex(pin)||authorityPin(pem)!==pin)fail('AUTHORITY_PIN_DRIFT');return publicKey(pem);}
function envelope(privatePem,domain,body){const k=createPrivateKey(privatePem);if(k.asymmetricKeyType!=='ed25519')fail('AUTHORITY_KEY_INVALID');return {body,signature:sign(null,bytes(domain,body),k).toString('hex')};}
function openEnvelope(record,key,domain){if(!exactKeys(record,['body','signature'])||typeof record.signature!=='string'||!/^[a-f0-9]{128}$/.test(record.signature)||!verify(null,bytes(domain,record.body),key,Buffer.from(record.signature,'hex')))fail('OPERATOR_SIGNATURE_INVALID');return record.body;}
function roots(root,anchor){mailboxDir(root);mailboxDir(anchor);const rel=path.relative(root,anchor),rev=path.relative(anchor,root);if(!rel||!rev||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel))||(!rev.startsWith('..'+path.sep)&&rev!=='..'&&!path.isAbsolute(rev)))fail('AUTHORITY_STORE_NOT_SEPARATE');}
// Directory fsync is available on Linux; Windows directory persistence is NOT qualified.
function syncDir(dir){if(process.platform==='linux'){const fd=openSync(dir,'r');try{fsyncSync(fd);}finally{closeSync(fd);}}}
function durablePublish(file,obj){publishJson(file,obj);syncDir(path.dirname(file));}
function validPlan(plan){if(!uuid(plan?.runId)||!hex(plan.releaseHash)||plan.liveExecution!=='SEALED'||plan.mode!=='SEALED_FIXTURE'||!Number.isSafeInteger(plan.createdMs)||!Number.isSafeInteger(plan.expiresMs)||plan.expiresMs-plan.createdMs!==900000)fail('TRUST_PLAN_INVALID');}
export function signOperatorApproval(plan,root,anchor,privatePem,now=Date.now()){validPlan(plan);roots(root,anchor);if(!Number.isSafeInteger(now)||now<plan.createdMs||now>=plan.expiresMs)fail('OPERATOR_APPROVAL_EXPIRED');return envelope(privatePem,'approval',{schema:1,mode:'OFFLINE_ONLY',runId:plan.runId,planDigest:digest(plan),root,anchor,issuedMs:now,expiresMs:plan.expiresMs});}
function checkApproval(plan,approval,root,anchor,key,now,expiry=true){validPlan(plan);const a=openEnvelope(approval,key,'approval');if(!exactKeys(a,['schema','mode','runId','planDigest','root','anchor','issuedMs','expiresMs'])||a.schema!==1||a.mode!=='OFFLINE_ONLY'||a.runId!==plan.runId||a.planDigest!==digest(plan)||a.root!==root||a.anchor!==anchor||a.expiresMs!==plan.expiresMs||!Number.isSafeInteger(a.issuedMs)||a.issuedMs<plan.createdMs||a.issuedMs>=a.expiresMs||expiry&&(a.issuedMs>now||now>=a.expiresMs))fail('OPERATOR_APPROVAL_BINDING');return a;}
const claimPath=(anchor,id)=>path.join(anchor,id+'.consumed.json');
const finalPath=(anchor,id)=>path.join(anchor,id+'.final.json');
function checkClaim(root,anchor,plan,approval,pin){const c=readJson(claimPath(anchor,plan.runId));if(!exactKeys(c,['schema','root','runId','planDigest','approvalDigest','authorityPin','mode'])||c.schema!==1||c.root!==root||c.runId!==plan.runId||c.planDigest!==digest(plan)||c.approvalDigest!==digest(approval)||c.authorityPin!==pin||c.mode!=='CONSUMED_NO_REPLAY')fail('CONSUMPTION_BINDING');return c;}
// Independently retain this exact authenticated-approval-bound consumption digest.
export function verifyConsumedFixture({root,anchor,plan,approval,publicPem,pin}){
 roots(root,anchor);const pub=checkedKey(publicPem,pin);checkApproval(plan,approval,root,anchor,pub,0,false);
 return digest(checkClaim(root,anchor,plan,approval,pin));
}
export async function executeTrustedFixture({root,anchor,plan,approval,publicPem,pin,key,evidence,inputs}){
 roots(root,anchor);const pub=checkedKey(publicPem,pin);checkApproval(plan,approval,root,anchor,pub,Date.now());
 // Consume before any worker launch; never remove this record on failure. Same trusted store across run roots.
 durablePublish(claimPath(anchor,plan.runId),{schema:1,root,runId:plan.runId,planDigest:digest(plan),approvalDigest:digest(approval),authorityPin:pin,mode:'CONSUMED_NO_REPLAY'});
 // HMAC is a separate broker-local fixture key, not the operator signing key.
 return executeBroker({root,plan,approval:approveFixture(plan,key),key,evidence,inputs});
}
function inspectRun({root,anchor,plan,approval,publicPem,pin,key},head){roots(root,anchor);const pub=checkedKey(publicPem,pin);checkApproval(plan,approval,root,anchor,pub,0,false);const claim=checkClaim(root,anchor,plan,approval,pin);const dir=path.join(root,plan.runId);const activation=readJson(path.join(dir,'activation.json'));if(digest(activation.plan)!==digest(plan))fail('RUN_PLAN_DRIFT');const state=recoverBroker(dir,key,head);return {claim,state};}
// Separate authority signs a terminal checkpoint after verifying the authenticated fixture result.
// The authority must independently obtain the expected head, not trust an arbitrary local completion file.
export function anchorTerminal(options,head,privatePem){if(!hex(head))fail('EXPECTED_HEAD_REQUIRED');const {claim,state}=inspectRun(options,head);const audit=path.join(options.root,options.plan.runId,'audit');const names=readdirSync(audit).sort();const last=names.length?readJson(path.join(audit,names.at(-1))):null;if(!last||digest(last)!==head||last.body.kind!=='FINISH'||!['COMPLETE_NO_REPLAY','QUARANTINED_NO_REPLAY'].includes(state.status))fail('TERMINAL_CHECKPOINT_REQUIRED');const body={schema:1,runId:options.plan.runId,claimDigest:digest(claim),auditHead:head,stateDigest:digest(state),status:state.status,mode:'OFFLINE_ONLY'};const record=envelope(privatePem,'terminal',body);openEnvelope(record,checkedKey(options.publicPem,options.pin),'terminal');durablePublish(finalPath(options.anchor,options.plan.runId),record);return record;}
export function recoverTrustedFixture(options){roots(options.root,options.anchor);const pub=checkedKey(options.publicPem,options.pin);checkApproval(options.plan,options.approval,options.root,options.anchor,pub,0,false);const claim=checkClaim(options.root,options.anchor,options.plan,options.approval,options.pin);const file=finalPath(options.anchor,options.plan.runId);if(!existsSync(file))return {status:'CONSUMED_UNANCHORED_NO_REPLAY',liveExecution:'SEALED',actualApiCalls:0};const b=openEnvelope(readJson(file),pub,'terminal');if(!exactKeys(b,['schema','runId','claimDigest','auditHead','stateDigest','status','mode'])||b.schema!==1||b.mode!=='OFFLINE_ONLY'||b.runId!==options.plan.runId||b.claimDigest!==digest(claim)||!hex(b.auditHead)||!hex(b.stateDigest))fail('TERMINAL_ANCHOR_BINDING');const {state}=inspectRun(options,b.auditHead);if(digest(state)!==b.stateDigest||state.status!==b.status)fail('TERMINAL_STATE_DRIFT');return {...state,authorityPin:options.pin,anchorStatus:'SIGNED_TERMINAL_VERIFIED',directoryDurability:process.platform==='linux'?'FSYNC_REQUESTED':'WINDOWS_UNQUALIFIED'};}
export function writeTrustDashboard(file,state){const complete=state.status==='COMPLETE_NO_REPLAY'&&state.anchorStatus==='SIGNED_TERMINAL_VERIFIED';const n=x=>Number.isSafeInteger(x)&&x>=0?String(x):'unknown';const html=`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><title>Offline broker trust</title><h1>${complete?'Anchored fixture complete':'Blocked / unanchored — no replay'}</h1><p>Settled: ${n(state.completed)}/8; held: ${n(state.held)}; synthetic microdollars: ${n(state.spent)}</p><p>Live execution SEALED. No provider charges.</p>`;writeFileSync(file,html,{flag:'wx',mode:0o600});}
export function executeLive097(){requireLiveRelease();}
export function decryptLive097(){requireLiveRelease();}
