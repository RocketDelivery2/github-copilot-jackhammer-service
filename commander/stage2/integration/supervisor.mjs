import {spawnSync} from 'node:child_process';
import path from 'node:path';
// Trusted fixture processes only. No arbitrary model commands.
export function superviseFixture(args,{cwd,env,timeout=1000}={}){
 if(!Array.isArray(args)||!path.isAbsolute(cwd)||!Number.isInteger(timeout)||timeout<1||timeout>10000)throw Error('INVALID_PROCESS');
 const r=spawnSync(process.execPath,args,{cwd,env,timeout,maxBuffer:65536,encoding:'utf8',shell:false,windowsHide:true});
 if(r.error||r.signal||r.status===null)return {status:'TERMINATION_UNKNOWN'};
 return {status:r.status===0?'PASS':'FAIL',stdout:r.stdout};
}
