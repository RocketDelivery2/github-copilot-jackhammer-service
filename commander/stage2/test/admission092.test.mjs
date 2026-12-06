import test from 'node:test';import assert from 'node:assert/strict';import {validatePrior,validateStaging,priorZip,priorManifest} from '../live-integration/admission092.mjs';
const h='a'.repeat(64),f={Root:'C:\\ProgramData\\example',ManifestHash:h,QualificationHash:h},r={schema:1,status:'OFFLINE_INSTALL_APPROVED',releaseHash:priorZip,releaseManifestHash:priorManifest,liveExecution:'SEALED'},c={schema:1,status:'OFFLINE_INSTALL_COMPLETE',receiptHash:h,liveExecution:'SEALED',fiveRole:f};
test('prior exact receipt accepted',()=>assert.equal(validatePrior(r,c,h),f));
for(const [k,v] of Object.entries(r))test('prior rejects drift '+k,()=>assert.throws(()=>validatePrior({...r,[k]:null},c,h)));
for(const k of Object.keys(c))test('completion rejects drift '+k,()=>assert.throws(()=>validatePrior(r,{...c,[k]:null},h)));
const e={identities:{codex:'sid'},manifestHash:h,qualificationHash:h},s={schema:1,role:'codex',sid:'sid',manifestHash:h,qualificationHash:h,claimHash:h,ciphertextHash:h,mode:'fixture',status:'SYNTHETIC_STAGING_PASS'};
test('staging accepted',()=>assert.equal(validateStaging(s,'codex',e,h,h),true));for(const k of Object.keys(s))test('staging rejects drift '+k,()=>assert.throws(()=>validateStaging({...s,[k]:null},'codex',e,h,h)));
