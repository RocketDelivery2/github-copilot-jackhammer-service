// Offline qualification only. Separate signing and execution interfaces; this CLI rehearses both.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {readJson,publishJson} from '../production/mailbox.mjs';
import {pin,runPinned,isolatedEnvironment} from '../bridge/process.mjs';
import {inventoryRuntime} from './runtime-inventory.mjs';
import {prepareBroker} from './broker096.mjs';
import {authorityPin,signOperatorApproval,executeTrustedFixture,anchorTerminal,recoverTrustedFixture,writeTrustDashboard} from './trust097.mjs';
try{
 const [action,...args]=process.argv.slice(2);
 if(action==='inspect'&&args.length===3){
  const [root,anchor,p]=args,authority=readJson(path.join(anchor,'authority.json')),plan=readJson(path.join(root,'plan097.json')),approval=readJson(path.join(anchor,'approval.json')),k=readJson(path.join(root,'fixture-recovery-key.json'));
  if(authority.mode!=='REHEARSAL_ONLY'||authority.pin!==p||k.mode!=='SYNTHETIC_ONLY'||typeof k.key!=='string'||!(/^[a-f0-9]{64}$/).test(k.key))throw Error('RECOVERY_INPUT_INVALID');
  const key=Buffer.from(k.key,'hex');try{console.log(JSON.stringify(recoverTrustedFixture({root,anchor,plan,approval,publicPem:authority.publicPem,pin:p,key})));}finally{key.fill(0);}
 }else{
 if(action!=='fixture'||args.length!==6)throw Error('SEALED_CLI_ARGUMENTS');
 const [evidenceFile,root,anchor,releaseHash,nodeHash,helperFile]=args;
 const evidence=readJson(evidenceFile),node=pin(process.execPath);if(node.hash!==nodeHash)throw Error('NODE_PIN_DRIFT');
 const helper=helperFile==='none'?null:pin(helperFile);if(helper&&helper.hash!==evidence.runtimes?.['JobRunner.exe'])throw Error('HELPER_PIN_DRIFT');
 mkdirSync(root,{mode:0o700});mkdirSync(anchor,{mode:0o700});
 let jobProbe='WINDOWS_UNQUALIFIED';
 if(process.platform==='win32'){const marker=path.join(root,'descendant.started');const probe=fileURLToPath(new URL('./job-probe097.mjs',import.meta.url));const result=await runPinned(node,[probe,'parent',marker],{cwd:root,env:isolatedEnvironment(root),timeout:5000,helper});if(result.status!=='BLOCKED'||result.reason!=='TIME_LIMIT'||result.terminationConfirmed!==true||readFileSync(marker,'utf8')!=='DESCENDANT_STARTED')throw Error('JOB_TREE_PROBE_FAILED');jobProbe='NESTED_JOB_TIMEOUT_REPORTED_EMPTY';}
 const inputs={};for(const role of ['codex','copilot']){const dir=path.join(root,role);mkdirSync(dir);writeFileSync(path.join(dir,role+'.exe'),'JH097 non-executable synthetic fixture',{flag:'wx'});const r=inventoryRuntime(dir,role+'.exe');inputs[role]={root:dir,pins:{executableHash:r.executable.hash,inventoryHash:r.inventoryHash}};}
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');const publicPem=publicKey.export({type:'spki',format:'pem'}),privatePem=privateKey.export({type:'pkcs8',format:'pem'}),key=randomBytes(32),p=authorityPin(publicPem);
 const plan=prepareBroker({evidence,inputs,releaseHash,node,helper,reserves:{commander:100000,copilot:100000,codex:100000,reviewer:100000}}),approval=signOperatorApproval(plan,root,anchor,privatePem);
 publishJson(path.join(anchor,'authority.json'),{mode:'REHEARSAL_ONLY',publicPem,pin:p});publishJson(path.join(anchor,'approval.json'),approval);publishJson(path.join(root,'fixture-recovery-key.json'),{mode:'SYNTHETIC_ONLY',key:key.toString('hex')});publishJson(path.join(root,'plan097.json'),plan);
 try{const options={root,anchor,plan,approval,publicPem,pin:p,key,evidence,inputs};const result=await executeTrustedFixture(options);anchorTerminal(options,result.auditHead,privatePem);const recovery=recoverTrustedFixture(options);writeTrustDashboard(path.join(root,'dashboard097.html'),recovery);publishJson(path.join(root,'completion097.json'),{...result,status:result.status==='V096_OFFLINE_BROKER_COMPLETE'&&recovery.status==='COMPLETE_NO_REPLAY'?'V097_OFFLINE_TRUST_COMPLETE':'V097_OFFLINE_TRUST_BLOCKED',jobProbe,authorityPin:p,anchorStatus:recovery.anchorStatus,directoryDurability:recovery.directoryDurability});if(recovery.status!=='COMPLETE_NO_REPLAY'||result.status!=='V096_OFFLINE_BROKER_COMPLETE')throw Error('TRUST_FIXTURE_BLOCKED');console.log('V097_OFFLINE_TRUST_COMPLETE');}finally{key.fill(0);}
}
}catch{console.error('V097_OFFLINE_TRUST_BLOCKED');process.exitCode=1;}
