// Artifact-backed admission, never an authority to decrypt credentials or dispatch live.
import path from 'node:path';
import {opendirSync,lstatSync} from 'node:fs';
import {hashFile} from '../deployment/preflight.mjs';
import {inventoryRuntime} from './runtime-inventory.mjs';
import {digest,exactKeys} from '../src/policy.mjs';
import {readJson,mailboxDir} from '../production/mailbox.mjs';
import {inspectHostClaim,recoverWithRetainedAnchor} from './host098.mjs';
import {verifyConsumedFixture} from './trust097.mjs';
import {requireLiveRelease} from '../production/gate.mjs';
const fail=x=>{throw Error(x);};
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const roles=['operator','commander','copilot','codex','reviewer'];
const kinds=['operatorToken','signingCustody','externalConsumption','externalRollbackAnchor','roleIsolation','loadedDependencies','jobTermination','crashRecovery','providerProtocol'];
const bool=x=>x===true;
function boundedNames(root){const d=opendirSync(root),names=[];try{let e;while((e=d.readSync())!==null){if(names.length>=kinds.length)fail('EVIDENCE_INVENTORY_DRIFT');names.push(e.name);}return names.sort();}finally{d.closeSync();}}
// Every artifact has an exact type, challenge, release and deployment binding.
// These are observations/claims, not authenticated collectors or production qualification.
function validateDetails(kind,d,p){
 switch(kind){
 case 'operatorToken': return exactKeys(d,['sid','authenticated','administrator','observation'])&&d.sid===p.identities.operator&&bool(d.authenticated)&&d.administrator===false&&d.observation==='WINDOWS_PIPE_TOKEN';
 case 'signingCustody': return exactKeys(d,['sid','syntheticOnly','roundTrip','publicKeyDigest'])&&d.sid===p.identities.operator&&bool(d.syntheticOnly)&&bool(d.roundTrip)&&hex(d.publicKeyDigest);
 case 'externalConsumption': return exactKeys(d,['claimDigest','approvalDigest','noReplay'])&&hex(d.claimDigest)&&hex(d.approvalDigest)&&bool(d.noReplay);
 case 'externalRollbackAnchor': return exactKeys(d,['terminalDigest','retainedDigest'])&&hex(d.terminalDigest)&&d.terminalDigest===d.retainedDigest;
 case 'roleIsolation': return exactKeys(d,['observedSids','privilegedRoles'])&&exactKeys(d.observedSids,roles)&&digest(d.observedSids)===digest(p.identities)&&Array.isArray(d.privilegedRoles)&&d.privilegedRoles.length===0;
 case 'loadedDependencies': return exactKeys(d,['runtimePolicies','inventories','observedOnly'])&&exactKeys(d.inventories,['codex','copilot'])&&Object.values(d.inventories).every(hex)&&digest(d.runtimePolicies)===digest(p.runtimePolicies)&&bool(d.observedOnly);
 case 'jobTermination': return exactKeys(d,['descendantStarted','terminationReportedEmpty','probeDigest'])&&bool(d.descendantStarted)&&bool(d.terminationReportedEmpty)&&hex(d.probeDigest);
 case 'crashRecovery': return exactKeys(d,['status','replayAttempted','consumptionDigest'])&&['COMPLETE_NO_REPLAY','CONSUMED_UNANCHORED_NO_REPLAY'].includes(d.status)&&d.replayAttempted===false&&hex(d.consumptionDigest);
 case 'providerProtocol': return exactKeys(d,['mode','actualApiCalls','fixtureDigest'])&&d.mode==='OFFLINE_ONLY'&&d.actualApiCalls===0&&hex(d.fixtureDigest);
 default:return false;
 }
}
export function inspectEvidenceBundle(record,policy,root,now=Date.now()){
 const claim=inspectHostClaim(record,policy,now);mailboxDir(root);
 const names=boundedNames(root),expected=kinds.map(k=>k+'.json').sort();
 if(digest(names)!==digest(expected))fail('EVIDENCE_INVENTORY_DRIFT');
 const artifacts={};const fileIds=new Set();
 for(const kind of kinds){
  const file=path.join(root,kind+'.json'),st=lstatSync(file);if(st.nlink!==1)fail('EVIDENCE_HARDLINK');const id=`${st.dev}:${st.ino}`;if(fileIds.has(id))fail('EVIDENCE_FILE_ALIAS');fileIds.add(id);
  const a=readJson(file);
  if(digest(a)!==record.body.evidence[kind])fail('EVIDENCE_DIGEST_DRIFT');
  if(!exactKeys(a,['schema','kind','mode','releaseHash','deploymentDigest','challenge','details'])||a.schema!==1||a.kind!==kind||a.mode!=='SEALED_OBSERVATION'||a.releaseHash!==policy.releaseHash||a.deploymentDigest!==policy.deploymentDigest||a.challenge!==policy.challenge||!validateDetails(kind,a.details,policy))fail('EVIDENCE_SEMANTICS_INVALID');
  artifacts[kind]=a;
 }
 if(artifacts.externalConsumption.details.claimDigest!==artifacts.crashRecovery.details.consumptionDigest)fail('EVIDENCE_CONSUMPTION_MISMATCH');
 // Reopen to detect changes during the collection. Protected roots are still a prerequisite.
 for(const kind of kinds)if(digest(readJson(path.join(root,kind+'.json')))!==record.body.evidence[kind])fail('EVIDENCE_DIGEST_DRIFT');
 if(digest(boundedNames(root))!==digest(expected))fail('EVIDENCE_INVENTORY_DRIFT');
 return {...claim,status:'ARTIFACTS_AND_CLAIMS_MATCH_ONLY',artifactCount:kinds.length,artifactSetDigest:digest(record.body.evidence),qualified:false,liveExecution:'SEALED'};
}
// A separately retained consumption digest is mandatory, even for a crash before run creation.
// No replay or settlement API: uncertain state is blocked. Terminal recovery also requires its pin.
export function recoverConsumed099(options,retainedConsumption,retainedTerminal=null){
 if(!hex(retainedConsumption))fail('RETAINED_CONSUMPTION_REQUIRED');
 const before=verifyConsumedFixture(options);
 if(before!==retainedConsumption)fail('RETAINED_CONSUMPTION_DRIFT');
 if(retainedTerminal===null){return {status:'CONSUMED_UNANCHORED_NO_REPLAY',consumptionDigest:before,terminalVerified:false,liveExecution:'SEALED',actualApiCalls:0};}
 const r=recoverWithRetainedAnchor(options,retainedTerminal);
 if(verifyConsumedFixture(options)!==before)fail('RETAINED_CONSUMPTION_DRIFT');
 return {...r,consumptionDigest:before,terminalVerified:true};
}
export function dispatchLive099(){requireLiveRelease();}
export function decryptLive099(){requireLiveRelease();}

// Compare actual bytes to an independently retained raw policy-file hash and the
// static Windows qualifier's observation. Signer claims are not re-attested here.
export function inspectRuntimeEvidence({root,executable,policyFile,policyHash,observationFile,observationHash}){
 if(!hex(policyHash)||!hex(observationHash)||!['codex.exe','copilot.exe'].includes(executable))fail('RUNTIME_EVIDENCE_POLICY');
 const readPinned=(file,hash)=>{if(hashFile(file,65536).hash!==hash)fail('RUNTIME_EVIDENCE_PIN_DRIFT');const value=readJson(file);if(hashFile(file,65536).hash!==hash)fail('RUNTIME_EVIDENCE_PIN_DRIFT');return value;};
 const p=readPinned(policyFile,policyHash),o=readPinned(observationFile,observationHash);
 if(!exactKeys(p,['schema','executable','files'])||p.schema!==1||p.executable!==executable||!Array.isArray(p.files)||p.files.length<1||p.files.length>250||!exactKeys(o,['schema','status','policyHash','executable','files','loadedDependenciesQualified','executed','liveExecution'])||o.schema!==1||o.status!=='STATIC_PUBLISHER_AND_BYTE_PINS_PASS'||o.policyHash!==policyHash||o.executable!==executable||o.executed!==false||o.loadedDependenciesQualified!==false||o.liveExecution!=='SEALED'||!Array.isArray(o.files)||o.files.length!==p.files.length)fail('RUNTIME_EVIDENCE_SEMANTICS');
 const validate=f=>exactKeys(f,['path','size','hash','signerSha256'])&&typeof f.path==='string'&&Number.isSafeInteger(f.size)&&f.size>0&&hex(f.hash)&&(/\.(exe|dll|node|sys|ocx|ps1|psm1|psd1|msi)$/i.test(f.path)?hex(f.signerSha256):f.signerSha256===null);
 if(!p.files.every(validate)||!o.files.every(validate))fail('RUNTIME_EVIDENCE_SEMANTICS');
 const byPath=a=>[...a].sort((x,y)=>x.path<y.path?-1:x.path>y.path?1:0);
 if(digest(byPath(p.files))!==digest(byPath(o.files)))fail('RUNTIME_OBSERVATION_DRIFT');
 const actual=inventoryRuntime(root,executable);
 if(digest(byPath(actual.files))!==digest(byPath(p.files.map(({path,size,hash})=>({path,size,hash})))))fail('RUNTIME_BYTES_DRIFT');
 return {status:'STATIC_POLICY_OBSERVATION_AND_BYTES_MATCH_ONLY',policyHash,observationHash,inventoryHash:actual.inventoryHash,fileCount:actual.files.length,publisherIndependentlyVerified:false,loadedDependenciesQualified:false,qualified:false,liveExecution:'SEALED',actualApiCalls:0};
}

// Validate the actual five admin-collected pipe receipts, not normalized digest claims.
// The reviewer must independently obtain the receipt hashes and challenge map.
export function inspectRoleReceipts({root,manifestHash,releaseManifestHash,identities,receipts}){
 mailboxDir(root);
 if(!hex(manifestHash)||!hex(releaseManifestHash)||!exactKeys(identities,roles)||!exactKeys(receipts,roles)||new Set(Object.values(identities)).size!==5||!Object.values(identities).every(x=>typeof x==='string'&&/^S-1-5-21-(\d+-){3}\d+$/.test(x)))fail('ROLE_RECEIPT_POLICY');
 const challenges=new Set(),keys=new Set(),pipes=new Set(),result={};
 for(const role of roles){
  const p=receipts[role];if(!exactKeys(p,['file','hash','challenge'])||!hex(p.hash)||!hex(p.challenge)||typeof p.file!=='string'||!new RegExp('^role099-'+role+'-[a-f0-9]{32}\\.json$').test(p.file)||challenges.has(p.challenge))fail('ROLE_RECEIPT_POLICY');
  challenges.add(p.challenge);const file=path.join(root,p.file);
  if(hashFile(file,65536).hash!==p.hash)fail('ROLE_RECEIPT_PIN_DRIFT');const r=readJson(file);if(hashFile(file,65536).hash!==p.hash)fail('ROLE_RECEIPT_PIN_DRIFT');
  if(!exactKeys(r,['schema','mode','role','sid','manifestHash','releaseManifestHash','challenge','pipe','publicKeyDigest','authenticated','administrator','syntheticProofVerified','dpapiCustodyIndependentlyVerified','liveExecution'])||r.schema!==1||r.mode!=='WINDOWS_PIPE_TOKEN_OBSERVATION_ONLY'||r.role!==role||r.sid!==identities[role]||r.manifestHash!==manifestHash||r.releaseManifestHash!==releaseManifestHash||r.challenge!==p.challenge||r.pipe!=='jh099-'+p.file.slice(-37,-5)||!hex(r.publicKeyDigest)||keys.has(r.publicKeyDigest)||pipes.has(r.pipe)||r.authenticated!==true||r.administrator!==false||r.syntheticProofVerified!==true||r.dpapiCustodyIndependentlyVerified!==false||r.liveExecution!=='SEALED')fail('ROLE_RECEIPT_SEMANTICS');
  keys.add(r.publicKeyDigest);pipes.add(r.pipe);result[role]=p.hash;
 }
 return {status:'ROLE_RECEIPTS_MATCH_ONLY',receiptCount:5,receiptSetDigest:digest(result),roleIsolationQualified:false,signingCustodyQualified:false,qualified:false,liveExecution:'SEALED',actualApiCalls:0};
}
