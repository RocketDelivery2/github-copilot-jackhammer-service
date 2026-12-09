import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {readJson,publishJson} from '../production/mailbox.mjs';
import {pin} from '../bridge/process.mjs';
import {inventoryRuntime} from './runtime-inventory.mjs';
import {prepareBroker,approveFixture,executeBroker,recoverBroker} from './broker096.mjs';
try{
 const [action,...args]=process.argv.slice(2);
 if(action==='inspect'&&args.length===3){const [root,id,head]=args;if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)||!/^([a-f0-9]{64})$/.test(head))throw Error('INSPECT_ARGUMENTS');const k=readJson(path.join(root,'fixture-authority.json'));if(k.mode!=='SYNTHETIC_ONLY'||typeof k.key!=='string'||!(/^[a-f0-9]{64}$/).test(k.key))throw Error('FIXTURE_AUTHORITY_REQUIRED');console.log(JSON.stringify(recoverBroker(path.join(root,id),Buffer.from(k.key,'hex'),head)));}
 else if(action==='fixture'&&args.length===5){const [evidenceFile,root,releaseHash,nodeHash,helperFile]=args;const evidence=readJson(evidenceFile);const node=pin(process.execPath);if(node.hash!==nodeHash)throw Error('NODE_PIN_DRIFT');const helper=helperFile==='none'?null:pin(helperFile);if(helper&&helper.hash!==evidence.runtimes?.['JobRunner.exe'])throw Error('HELPER_PIN_DRIFT');mkdirSync(root,{mode:0o700});const inputs={};for(const role of ['codex','copilot']){const dir=path.join(root,role);mkdirSync(dir);writeFileSync(path.join(dir,role+'.exe'),'JH096 synthetic non-executable fixture',{flag:'wx'});const r=inventoryRuntime(dir,role+'.exe');inputs[role]={root:dir,pins:{executableHash:r.executable.hash,inventoryHash:r.inventoryHash}};}
 const key=randomBytes(32);publishJson(path.join(root,'fixture-authority.json'),{key:key.toString('hex'),mode:'SYNTHETIC_ONLY'});try{const plan=prepareBroker({evidence,inputs,releaseHash,node,helper,reserves:{commander:100000,copilot:100000,codex:100000,reviewer:100000}});const approval=approveFixture(plan,key);const result=await executeBroker({root,plan,approval,key,evidence,inputs});publishJson(path.join(root,'completion096.json'),result);if(result.status!=='V096_OFFLINE_BROKER_COMPLETE')throw Error('BROKER_BLOCKED');console.log('V096_OFFLINE_BROKER_COMPLETE');}finally{key.fill(0);}}
 else throw Error('SEALED_CLI_ARGUMENTS');
}catch{console.error('V096_OFFLINE_BROKER_BLOCKED');process.exitCode=1;}
