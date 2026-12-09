import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,realpathSync} from 'node:fs';import os from 'node:os';import path from 'node:path';
import {inventoryRuntime} from '../live-integration/runtime-inventory.mjs';import {qualifyRuntimeBytes,bindAdmission,dispatch} from '../live-integration/admission093.mjs';
function fixture(t){const root=realpathSync(mkdtempSync(path.join(os.tmpdir(),'jh93-')));t.after(()=>rmSync(root,{recursive:true,force:true}));writeFileSync(path.join(root,'codex.exe'),'fixture');writeFileSync(path.join(root,'dep.dll'),'fixture dependency');const r=inventoryRuntime(root,'codex.exe');return {root,pins:{executableHash:r.executable.hash,inventoryHash:r.inventoryHash}};}
test('093 exact runtime bytes remain sealed',t=>{const {root,pins}=fixture(t);const r=qualifyRuntimeBytes(root,'codex.exe',pins);assert.equal(r.status,'PINNED_BYTES_ONLY');assert.equal(r.publisherQualified,false);assert.equal(r.executed,false);});
test('093 dependency drift blocks',t=>{const {root,pins}=fixture(t);writeFileSync(path.join(root,'dep.dll'),'changed');assert.throws(()=>qualifyRuntimeBytes(root,'codex.exe',pins),/RUNTIME_PIN_DRIFT/);});
test('093 extra dependency blocks',t=>{const {root,pins}=fixture(t);writeFileSync(path.join(root,'extra.dll'),'new');assert.throws(()=>qualifyRuntimeBytes(root,'codex.exe',pins),/RUNTIME_PIN_DRIFT/);});
test('093 malformed pins block',t=>{const {root}=fixture(t);assert.throws(()=>qualifyRuntimeBytes(root,'codex.exe',{}),/RUNTIME_PINS_REQUIRED/);});
test('093 missing evidence blocks',()=>assert.throws(()=>bindAdmission({},{}),/PRIOR_EVIDENCE_REQUIRED/));
test('093 missing runtime blocks',()=>assert.throws(()=>bindAdmission({status:'V092_PRIOR_EVIDENCE_PINS_PASS',syntheticStaging:true,liveExecution:'SEALED'},{}),/RUNTIME_EVIDENCE_REQUIRED/));
test('093 dispatch stays sealed',()=>assert.throws(()=>dispatch(),/LIVE_EXECUTION_DISABLED/));
