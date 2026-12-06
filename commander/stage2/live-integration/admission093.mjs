// Offline qualification only. Never invokes a provider or reads credentials.
import {inventoryRuntime} from './runtime-inventory.mjs';
import {exactKeys,digest} from '../src/policy.mjs';
import {requireLiveRelease} from '../production/gate.mjs';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function qualifyRuntimeBytes(root,exe,pins){
 if(!exactKeys(pins,['executableHash','inventoryHash'])||!Object.values(pins).every(hex))throw Error('RUNTIME_PINS_REQUIRED');
 const evidence=inventoryRuntime(root,exe);
 if(evidence.executable.hash!==pins.executableHash||evidence.inventoryHash!==pins.inventoryHash)throw Error('RUNTIME_PIN_DRIFT');
 return {...evidence,status:'PINNED_BYTES_ONLY',publisherQualified:false,loadedDependenciesQualified:false,liveExecution:'SEALED'};
}
export function bindAdmission(evidence,runtimes){
 if(!evidence||evidence.status!=='V092_PRIOR_EVIDENCE_PINS_PASS'||evidence.syntheticStaging!==true||evidence.liveExecution!=='SEALED')throw Error('PRIOR_EVIDENCE_REQUIRED');
 if(!exactKeys(runtimes,['codex','copilot'])||!Object.values(runtimes).every(r=>r?.status==='PINNED_BYTES_ONLY'&&r.liveExecution==='SEALED'&&hex(r.inventoryHash)))throw Error('RUNTIME_EVIDENCE_REQUIRED');
 return {schema:1,status:'OFFLINE_ADMISSION_ONLY',evidenceDigest:digest(evidence),runtimeDigest:digest(runtimes),liveExecution:'SEALED',actualApiCalls:0};
}
export function dispatch(){requireLiveRelease();}
