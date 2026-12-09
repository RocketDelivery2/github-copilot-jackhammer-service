import {readFileSync,writeFileSync} from 'node:fs';
import {message} from './protocol.mjs';
import {spawn} from 'node:child_process';
const [kind,sessionId,usageFile]=process.argv.slice(2);
if(kind==='copilot'){
 const {assignment:a,decision,history}=JSON.parse(readFileSync(0,'utf8'));message(decision,a);if(decision.action!=='INCREMENT'||!Array.isArray(history)||history.at(-1)?.role!=='commander')process.exit(2);
 const reply={runId:a.runId,head:a.head,iteration:a.iteration,action:'INCREMENT',finding:'VALUE_NOT_READY'};
 for(const e of [{type:'session.start',data:{sessionId}},{type:'assistant.turn_start'},{type:'assistant.message',data:{content:JSON.stringify(reply),toolRequests:[]}},{type:'assistant.turn_end'},{type:'session.idle'}])console.log(JSON.stringify(e));
 writeFileSync(usageFile,JSON.stringify({sessionId,credits:2}),{flag:'wx'});
}else if(kind==='hang'){setInterval(()=>{},1000);}
else if(kind==='overflow'){process.stdout.write('x'.repeat(100000));}
else if(kind==='child'){const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});console.log(c.pid);setInterval(()=>{},1000);}
else if(['test','build','lint'].includes(kind)){const v=readFileSync('value.txt','utf8');process.exitCode=kind==='test'?(v==='2\n'?0:1):(/^[0-2]\n$/.test(v)?0:1);}
else process.exitCode=2;
