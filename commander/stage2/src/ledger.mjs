import { mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, readdirSync, readFileSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { digest, exactKeys } from './policy.mjs';
export function exclusiveJson(file, data) {
  const fd=openSync(file,'wx',0o600);
  try { writeFileSync(fd,JSON.stringify(data,null,2)+'\n','utf8'); fsyncSync(fd); } finally { closeSync(fd); }
}
export function createLedger(dir) {
  // Never resume or overwrite any existing directory, even after interruption.
  mkdirSync(dir,{mode:0o700});
  let sequence=0, previous='0'.repeat(64);
  return { append(type, data) {
    const body={sequence:++sequence,previous,type,data};
    const record={...body,hash:digest(body)};
    exclusiveJson(path.join(dir,`${String(sequence).padStart(4,'0')}.json`),record);
    previous=record.hash; return record;
  }};
}
export function verifyLedger(dir) {
  const names=readdirSync(dir).filter(x=>/^\d{4}\.json$/.test(x)).sort();
  let previous='0'.repeat(64), terminal=null, count=0;
  for(const name of names) {
    const p=path.join(dir,name); const stat=lstatSync(p);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024) throw new Error('Unsafe ledger file');
    const record=JSON.parse(readFileSync(p,'utf8'));
    if(!exactKeys(record,['sequence','previous','type','data','hash'])) throw new Error('Malformed ledger record');
    const {hash,...body}=record;
    if(terminal||name!==`${String(++count).padStart(4,'0')}.json`||body.sequence!==count||body.previous!==previous||digest(body)!==hash) throw new Error('Ledger integrity failure');
    if(count===1&&body.type!=='RUN_STARTED') throw new Error('Missing start');
    if(body.type==='RUN_FINISHED') terminal=body.data;
    previous=hash;
  }
  if(!count) throw new Error('Empty ledger');
  return {records:count,chainHead:previous,complete:terminal!==null,terminal};
}
