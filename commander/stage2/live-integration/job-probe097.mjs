import {spawn} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
// Fixed fixture: descendant signals it ran, then both processes wait until native JobRunner kills them.
const [mode,marker]=process.argv.slice(2);
if(!path.isAbsolute(marker))process.exit(2);
if(mode==='child'){writeFileSync(marker,'DESCENDANT_STARTED',{flag:'wx'});setInterval(()=>{},1000);}
else if(mode==='parent'){const c=spawn(process.execPath,[fileURLToPath(import.meta.url),'child',marker],{stdio:'ignore',windowsHide:true,shell:false});c.on('error',()=>process.exit(2));setInterval(()=>{},1000);}
else process.exit(2);
