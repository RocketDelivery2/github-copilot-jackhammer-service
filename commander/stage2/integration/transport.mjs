import https from 'node:https';
import {performance} from 'node:perf_hooks';
import {commanderRequest,parseReport,codexRequest} from './adapters.mjs';
export function activationGate(){throw Error('LIVE_EXECUTION_DISABLED');}
// Private production transport: deliberately unreachable from exported entrypoints.
async function productionTransport(body, credential){
 activationGate();
 return new Promise((resolve,reject)=>{
  const req=https.request('https://api.openai.com/v1/responses',{method:'POST',agent:false,rejectUnauthorized:true,headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}},res=>{
   if(res.statusCode!==200){res.destroy();reject(Error('HTTP_STATUS'));return;}
   let n=0;const chunks=[];res.on('data',c=>{n+=c.length;if(n>65536){req.destroy(Error('RESPONSE_LIMIT'));return;}chunks.push(c);});res.on('error',()=>reject(Error('TRANSPORT_UNKNOWN')));res.on('end',()=>resolve(Buffer.concat(chunks).toString('utf8')));
  });const timer=setTimeout(()=>req.destroy(Error('DEADLINE')),10000);req.on('error',()=>reject(Error('TRANSPORT_UNKNOWN')));req.on('close',()=>clearTimeout(timer));req.end(body);
 });
}
export async function simulatedRequest(a,model,transport){
 const body=JSON.stringify(commanderRequest(a,model).body);if(Buffer.byteLength(body)>65536)throw Error('REQUEST_LIMIT');
 const start=performance.now();let timer;try{const raw=await Promise.race([Promise.resolve().then(()=>transport(body)),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('TRANSPORT_UNKNOWN')),1000);})]);if(performance.now()-start>1000||typeof raw!=='string'||Buffer.byteLength(raw)>65536)throw Error('RESPONSE_LIMIT');const r=JSON.parse(raw);if(r.status!=='completed'||r.output?.length!==1||r.output[0].type!=='message'||r.output[0].content?.length!==1||r.output[0].content[0].type!=='output_text')throw Error('RESPONSE_INVALID');return parseReport(r.output[0].content[0].text,a);}finally{clearTimeout(timer);}
}
export function codexLive(a,paths){activationGate();return codexRequest(a,paths);}
export function reviewerLive(){activationGate();}
export function parseCodexEvents(raw,a){
 if(typeof raw!=='string'||Buffer.byteLength(raw)>65536)throw Error('EVENT_LIMIT');const lines=raw.trim().split(/\r?\n/);if(lines.length>256)throw Error('EVENT_LIMIT');const events=lines.map(x=>JSON.parse(x));if(events[0]?.type!=='thread.started'||events[1]?.type!=='turn.started'||events.at(-1)?.type!=='turn.completed')throw Error('EVENT_SEQUENCE');let report;for(const e of events.slice(2,-1)){if(e.type==='item.completed'&&e.item?.type==='agent_message'&&!report)report=parseReport(e.item.text,a);else throw Error('UNQUALIFIED_EVENT');}if(!report)throw Error('MISSING_REPORT');const u=events.at(-1).usage;if(!u||!['input_tokens','output_tokens'].every(k=>Number.isSafeInteger(u[k])&&u[k]>=0))throw Error('USAGE_INVALID');return {report,usage:u};
}
