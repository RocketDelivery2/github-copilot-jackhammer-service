// Offline durable dispatch-state model. No provider callback or credential access.
import path from 'node:path';
import {mkdirSync,readdirSync} from 'node:fs';
import {publishJson,readJson,mailboxDir} from '../production/mailbox.mjs';
import {digest,exactKeys} from '../src/policy.mjs';
import {SCHEDULE,validateReserves} from './planning.mjs';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fail=()=>{throw Error('JOURNAL_INVALID');};
export function createJournal(root,id,binding,reserves){
 mailboxDir(root);if(!hex(id)||!hex(binding))fail();validateReserves(reserves);
 const dir=path.join(root,id);mkdirSync(dir,{mode:0o700});publishJson(path.join(dir,'plan.json'),{id,binding,reserves,mode:'OFFLINE_ONLY'});return dir;
}
export function inspectJournal(dir,through=null){
 mailboxDir(dir);const p=readJson(path.join(dir,'plan.json'));if(!exactKeys(p,['id','binding','reserves','mode'])||!hex(p.id)||!hex(p.binding)||path.basename(dir)!==p.id||p.mode!=='OFFLINE_ONLY')fail();validateReserves(p.reserves);
 let head=digest(p),completed=0,held=0,spent=0,terminal=false,active=false,records=0;
 const names=readdirSync(dir).filter(n=>n!=='plan.json').sort();
 if(names.length>16||through!==null&&(!Number.isSafeInteger(through)||through<0||through>names.length))fail();
 if(through!==null)names.splice(through);
 for(const n of names){if(terminal||n!==String(++records).padStart(3,'0')+'.json')fail();const e=readJson(path.join(dir,n));if(!exactKeys(e,['previous','kind','role','amount'])||e.previous!==head||e.role!==SCHEDULE[completed]||!Number.isSafeInteger(e.amount)||e.amount<0)fail();
 if(e.kind==='RESERVE'&&!active&&completed<SCHEDULE.length&&e.amount===p.reserves[e.role]){held=e.amount;active=true;}
 else if(e.kind==='SETTLE'&&active&&e.amount<=held){spent+=e.amount;held=0;active=false;completed++;}
 else if(e.kind==='UNKNOWN'&&active&&e.amount===held){terminal=true;}
 else fail();head=digest(e);}
 return {head,completed,held,spent,records,active,terminal,status:terminal||active?'QUARANTINED':completed===8?'COMPLETE':'OFFLINE_READY',liveExecution:'SEALED'};
}
// Single writer only. No automatic replay of an outstanding reservation.
export function recordFixture(dir,kind,amount){const s=inspectJournal(dir);if(s.terminal||s.completed===8||kind==='RESERVE'&&s.active||kind!=='RESERVE'&&!s.active)fail();const p=readJson(path.join(dir,'plan.json')),role=SCHEDULE[s.completed];if(!Number.isSafeInteger(amount)||amount<0||!(kind==='RESERVE'&&amount===p.reserves[role]||kind==='SETTLE'&&amount<=s.held||kind==='UNKNOWN'&&amount===s.held))fail();publishJson(path.join(dir,String(s.records+1).padStart(3,'0')+'.json'),{previous:s.head,kind,role,amount});return inspectJournal(dir);}
export function journalDashboard(dir){const s=inspectJournal(dir);return `<!doctype html><meta charset="utf-8"><title>Offline accounting</title><h1>${s.status}</h1><p>Completed: ${s.completed}/8</p><p>Reserved: ${s.held} microdollars</p><p>Settled: ${s.spent} microdollars</p><p>Live execution SEALED. Synthetic accounting only.</p>`;}
