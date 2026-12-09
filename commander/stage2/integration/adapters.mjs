// Descriptor-only integration boundary. No fetch, spawn, credential read or live transport.
import { exactKeys, digest, REQUIREMENTS, ALLOWED_FILES } from '../src/policy.mjs';
import path from 'node:path';
export const LIVE_ENABLED = false;
export function executeLive() { throw new Error('LIVE_EXECUTION_DISABLED'); }
const sha = s => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
const absolute = s => typeof s === 'string' && path.isAbsolute(s) && !/[\r\n\0]/.test(s);
export function assignment({head, iteration, requirements}) {
  if (!sha(head) || !Number.isInteger(iteration) || iteration<1 || iteration>5 || !Array.isArray(requirements) || !requirements.length || new Set(requirements).size!==requirements.length || !requirements.every(r=>REQUIREMENTS.includes(r))) throw new Error('INVALID_ASSIGNMENT');
  return {head,iteration,requirements:[...requirements],allowedFiles:[...ALLOWED_FILES],instruction:'Correct only listed requirements and files. No remote writes, credentials, settings, or cycle changes.'};
}
export const reportSchema = {type:'object',additionalProperties:false,required:['head','iteration','findings','changedFiles'],properties:{head:{type:'string'},iteration:{type:'integer'},findings:{type:'array',items:{type:'string'}},changedFiles:{type:'array',items:{type:'string'}}}};
export function commanderRequest(a, model) {
  if(typeof model!=='string'||!/^[a-zA-Z0-9._-]{1,100}$/.test(model)) throw new Error('INVALID_MODEL');
  return {method:'POST',url:'https://api.openai.com/v1/responses',body:{model,store:false,max_output_tokens:2048,input:JSON.stringify(a),text:{format:{type:'json_schema',name:'assignment_report',strict:true,schema:reportSchema}}},credential:'UNRESOLVED_OPERATOR_ONLY',enabled:false};
}
export function codexRequest(a,{node,entry,workspace,schema,output}) {
  if(![node,entry,workspace,schema,output].every(absolute)||path.dirname(output)===workspace)throw new Error('INVALID_PATH');
  return {executable:node,args:[entry,'exec','--json','--color','never','--ignore-user-config','--sandbox','workspace-write','--cd',workspace,'--output-schema',schema,'--output-last-message',output,'-'],stdin:JSON.stringify(a),enabled:false};
}
export function parseReport(raw,a) {
  if(typeof raw!=='string'||Buffer.byteLength(raw)>65536)throw new Error('REPORT_LIMIT');
  const r=JSON.parse(raw);
  if(!exactKeys(r,['head','iteration','findings','changedFiles'])||r.head!==a.head||r.iteration!==a.iteration||!Array.isArray(r.findings)||!Array.isArray(r.changedFiles)||new Set(r.findings).size!==r.findings.length||new Set(r.changedFiles).size!==r.changedFiles.length||!r.findings.every(x=>a.requirements.includes(x))||!r.changedFiles.every(x=>a.allowedFiles.includes(x)))throw new Error('INVALID_REPORT');
  return r;
}
export function reconcile(a,report,qa,review) {
  const r=parseReport(JSON.stringify(report),a);
  if(!exactKeys(qa,['candidate','tests','build','lint','changedFiles'])||!exactKeys(review,['candidate','findings'])||!sha(qa.candidate)||review.candidate!==qa.candidate||!Array.isArray(qa.changedFiles)||!Array.isArray(review.findings)||!qa.changedFiles.every(f=>a.allowedFiles.includes(f))||digest([...qa.changedFiles].sort())!==digest([...r.changedFiles].sort())||!review.findings.every(f=>a.requirements.includes(f))||![qa.tests,qa.build,qa.lint].every(s=>['PASS','FAIL'].includes(s)))throw new Error('INVALID_EVIDENCE');
  const open=[...new Set([...r.findings,...review.findings])];
  return {status:open.length?'CORRECTION_REQUIRED':[qa.tests,qa.build,qa.lint].every(x=>x==='PASS')?'SIMULATED_PASS':'BLOCKED',open,candidate:qa.candidate,live:false};
}
// Allowlist, never inherit API keys, Git credentials, proxy or user configuration.
export function workerEnvironment(source) {
  const out={}; for(const k of ['SystemRoot','WINDIR','TEMP','TMP','LANG'])if(typeof source[k]==='string')out[k]=source[k];return out;
}
export function qaDescriptors({node,npmEntry,workspace}) {
  if(![node,npmEntry,workspace].every(absolute))throw new Error('INVALID_PATH');
  return ['test','build','lint'].map(task=>({executable:node,args:[npmEntry,...(task==='test'?['test']:['run',task])],cwd:workspace,enabled:false}));
}
