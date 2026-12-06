import path from 'node:path';
import {mkdirSync,writeFileSync} from 'node:fs';
import {readJson} from '../production/mailbox.mjs';
import {inventoryRuntime} from './runtime-inventory.mjs';
import {runOffline} from './integrated095.mjs';
const [evidenceFile,root]=process.argv.slice(2);
const evidence=readJson(evidenceFile);mkdirSync(root);const inputs={};
for(const role of ['codex','copilot']){const dir=path.join(root,role);mkdirSync(dir);writeFileSync(path.join(dir,role+'.exe'),'JH095 synthetic non-executable fixture');const r=inventoryRuntime(dir,role+'.exe');inputs[role]={root:dir,pins:{executableHash:r.executable.hash,inventoryHash:r.inventoryHash}};}
runOffline(root,evidence,inputs);console.log('V095_OFFLINE_FIXTURE_COMPLETE');
