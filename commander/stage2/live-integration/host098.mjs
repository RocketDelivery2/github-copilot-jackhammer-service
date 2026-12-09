// Offline host evidence and retained anchor contract. No host attestation is inferred
// from a signature alone. The signer, pin and retained digest must be independently trusted.
import path from 'node:path';
import {createPublicKey,verify,sign} from 'node:crypto';
import {digest,exactKeys} from '../src/policy.mjs';
import {readJson,mailboxDir} from '../production/mailbox.mjs';
import {authorityPin,recoverTrustedFixture} from './trust097.mjs';
import {identityMatrix} from './planning.mjs';
import {requireLiveRelease} from '../production/gate.mjs';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const fail=x=>{throw Error(x);};
const roles=['operator','commander','copilot','codex','reviewer'];
const providers=['codex','copilot'];
const claims=['operatorToken','signingCustody','externalConsumption','externalRollbackAnchor','roleIsolation','loadedDependencies','jobTermination','crashRecovery','providerProtocol'];
const frame=b=>Buffer.from('jackhammer:098:host-evidence\0'+digest(b));
// This API validates an independently signed *claim set*, never qualifies the host by itself.
export function signHostClaim(body,privateKey){return {body,signature:sign(null,frame(body),privateKey).toString('hex')};}
export function inspectHostClaim(record,policy,now=Date.now()){
 if(!exactKeys(policy,['authorityPem','authorityPin','releaseHash','deploymentDigest','identities','challenge','runtimePolicies'])||!hex(policy.authorityPin)||authorityPin(policy.authorityPem)!==policy.authorityPin||!hex(policy.releaseHash)||!hex(policy.deploymentDigest)||!hex(policy.challenge)||!Number.isSafeInteger(now))fail('HOST_POLICY_INVALID');
 identityMatrix(policy.identities);
 if(!exactKeys(policy.runtimePolicies,providers)||!providers.every(r=>hex(policy.runtimePolicies[r])))fail('RUNTIME_POLICY_PINS_REQUIRED');
 if(!exactKeys(record,['body','signature'])||typeof record.signature!=='string'||!/^[a-f0-9]{128}$/.test(record.signature)||!verify(null,frame(record.body),createPublicKey(policy.authorityPem),Buffer.from(record.signature,'hex')))fail('HOST_SIGNATURE_INVALID');
 const b=record.body;
 if(!exactKeys(b,['schema','mode','releaseHash','deploymentDigest','challenge','issuedMs','expiresMs','operatorSid','roleSids','runtimePolicies','evidence'])||b.schema!==1||b.mode!=='SEALED_HOST_CLAIMS'||b.releaseHash!==policy.releaseHash||b.deploymentDigest!==policy.deploymentDigest||b.challenge!==policy.challenge||b.operatorSid!==policy.identities.operator||digest(b.roleSids)!==digest(policy.identities)||digest(b.runtimePolicies)!==digest(policy.runtimePolicies)||!Number.isSafeInteger(b.issuedMs)||!Number.isSafeInteger(b.expiresMs)||b.issuedMs>now||now>=b.expiresMs||b.expiresMs-b.issuedMs>900000)fail('HOST_CLAIM_BINDING');
 if(!exactKeys(b.evidence,claims)||!claims.every(k=>hex(b.evidence[k])))fail('HOST_EVIDENCE_DIGESTS_REQUIRED');
 if(new Set(Object.values(b.evidence)).size!==claims.length)fail('HOST_EVIDENCE_ALIAS');
 return {status:'SIGNED_HOST_CLAIMS_ONLY',claimDigest:digest(record),liveExecution:'SEALED',qualified:false,actualApiCalls:0};
}
// Export this digest to an independently retained trusted store; never derive the
// expected digest from the file being recovered. Missing terminal evidence is a failure.
export function terminalDigest(anchor,runId){mailboxDir(anchor);if(!uuid(runId))fail('RUN_ID_INVALID');return digest(readJson(path.join(anchor,runId+'.final.json')));}
export function recoverWithRetainedAnchor(options,expectedTerminalDigest){
 if(!hex(expectedTerminalDigest))fail('RETAINED_TERMINAL_DIGEST_REQUIRED');
 const before=terminalDigest(options.anchor,options.plan.runId);
 if(before!==expectedTerminalDigest)fail('RETAINED_TERMINAL_DRIFT');
 const state=recoverTrustedFixture(options);
 if(state.anchorStatus!=='SIGNED_TERMINAL_VERIFIED'||terminalDigest(options.anchor,options.plan.runId)!==before)fail('RETAINED_TERMINAL_DRIFT');
 return {...state,retainedTerminalDigest:before,retention:'CALLER_PIN_MATCH_ONLY'};
}
export function dispatchLive098(){requireLiveRelease();}
export function decryptLive098(){requireLiveRelease();}
