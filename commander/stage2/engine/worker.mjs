// Fixed local fixture worker. Never accepts commands or repository paths from a model.
import {readFileSync,writeFileSync} from 'node:fs';
const [action]=process.argv.slice(2);
if(action==='hang') {setInterval(()=>{},1000);}
else if(action==='overflow') {process.stdout.write('x'.repeat(200000));}
else if(action==='implement') {
 const a=JSON.parse(readFileSync(0,'utf8'));
 if(![1,2,3,4,5].includes(a.iteration)||!/^[a-f0-9]{40}$/.test(a.head))process.exit(2);
 writeFileSync('value.txt',String(Math.min(a.iteration,2))+'\n');
 console.log(JSON.stringify({type:'thread.started',thread_id:'fixture'}));
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({head:a.head,iteration:a.iteration,changedFiles:['value.txt']})}}));
 console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:100,output_tokens:50}}));
} else if(['test','build','lint'].includes(action)) {
 const v=readFileSync('value.txt','utf8');
 process.exitCode=action==='test'?(v==='2\n'?0:1):(/^[0-2]\n$/.test(v)?0:1);
} else process.exitCode=2;
