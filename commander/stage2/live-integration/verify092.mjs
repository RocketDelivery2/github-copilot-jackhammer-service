import path from 'node:path';
import {readJson,publishJson} from '../production/mailbox.mjs';
import {hashFile} from '../deployment/preflight.mjs';
import {verifyFiveRole} from './deployment091.mjs';
import {validatePrior,validateStaging} from './admission092.mjs';
const [prior,out]=process.argv.slice(2);
try{const r=path.join(prior,'offline-install.json');const f=validatePrior(readJson(r),readJson(path.join(prior,'offline-complete.json')),hashFile(r,65536).hash);const e=verifyFiveRole(f.Root,f.ManifestHash,f.QualificationHash);for(const role of ['commander','copilot','codex','reviewer']){const base=path.join(f.Root,'admin-evidence',`stage-${role}-fixture-`);validateStaging(readJson(base+'receipt.json'),role,e,hashFile(base+'claim.json',65536).hash,hashFile(path.join(f.Root,'roles',role,'vault','staging-fixture.dpapi'),65536).hash);}publishJson(out,{...e,status:'V092_PRIOR_EVIDENCE_PINS_PASS',syntheticStaging:true,liveExecution:'SEALED'});console.log('V092_PRIOR_EVIDENCE_PINS_PASS');}catch{console.error('V092_PRIOR_EVIDENCE_BLOCKED');process.exitCode=1;}
