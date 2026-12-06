import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {bindAdmission,qualifyRuntimeBytes} from './admission093.mjs';
import {createJournal,recordFixture,journalDashboard} from './journal094.mjs';
import {publishJson,readJson,mailboxDir} from '../production/mailbox.mjs';
import {digest} from '../src/policy.mjs';
import {SCHEDULE} from './planning.mjs';
export function runOffline(root,evidence,runtimeInputs){
 mailboxDir(root);
 const runtimes=Object.fromEntries(['codex','copilot'].map(role=>{const r=runtimeInputs[role];return [role,qualifyRuntimeBytes(r.root,role+'.exe',r.pins)];}));
 const admission=bindAdmission(evidence,runtimes);
 const reserves={commander:100000,copilot:100000,codex:100000,reviewer:100000};
 const dir=createJournal(root,randomBytes(32).toString('hex'),digest(admission),reserves);
 publishJson(path.join(root,'admission095.json'),admission);
 let state;
 for(const role of SCHEDULE){recordFixture(dir,'RESERVE',reserves[role]);state=recordFixture(dir,'SETTLE',0);}
 writeFileSync(path.join(root,'dashboard095.html'),journalDashboard(dir),{flag:'wx'});
 const result={status:'V095_OFFLINE_FIXTURE_COMPLETE',journal:path.basename(dir),admissionDigest:digest(admission),completed:state.completed,actualApiCalls:0,liveExecution:'SEALED'};
 publishJson(path.join(root,'completion095.json'),result);return result;
}
