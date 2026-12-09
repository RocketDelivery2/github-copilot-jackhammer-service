// Candidate provider boundary. No configuration can lift the existing production seal.
import path from 'node:path';
import {existsSync,mkdirSync,readdirSync,realpathSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {digest,exactKeys} from '../src/policy.mjs';
import {response,parse,message,events,codexEvents,boundedText,messageSchema} from '../bridge/protocol.mjs';
import {providerCopilotArgs} from '../production/providers.mjs';
import {copilotUsageDelta} from '../bridge/adapters.mjs';
import {productionPost} from '../bridge/http.mjs';
import {runPinned,pin,isolatedEnvironment} from '../bridge/process.mjs';
import {requireLiveRelease} from '../production/gate.mjs';
import {validateRequest,HEX} from '../orchestration/contracts.mjs';
import {responsesCandidate} from '../orchestration/adapters.mjs';
import {readJson,publishJson} from '../production/mailbox.mjs';
import {safeDir} from '../orchestration/controller.mjs';
export const ROLES=Object.freeze(['commander','copilot','codex','reviewer']);
export const REQUIRED_FLAGS=Object.freeze({copilot:Object.freeze(['--no-auto-update','--session-id','--output-format','--stream','--no-ask-user','--no-custom-instructions','--no-remote','--no-remote-export','--no-bash-env','--no-experimental','--disable-builtin-mcps','--disallow-temp-dir','--available-tools','--deny-tool','--max-ai-credits','--usage-output-file','--model','--secret-env-vars','--no-color','--log-level']),codex:Object.freeze(['--json','--color','--ignore-user-config','--ignore-rules','--sandbox','--ephemeral','--cd','--output-schema','--output-last-message','--skip-git-repo-check','--model'])});
const modelName=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,100}$/.test(x)&&!['auto','REPLACE_ME','candidate-model'].includes(x);
const canonicalPath=x=>typeof x==='string'&&path.isAbsolute(x)&&path.normalize(x)===x&&!/[\x00-\x1f"]/u.test(x);
const filePin=x=>exactKeys(x,['file','hash'])&&canonicalPath(x.file)&&HEX(x.hash);
export function validateRuntimeEvidence(e,role){if(!['copilot','codex'].includes(role)||!exactKeys(e,['role','executable','version','help','dependencyInventoryHash'])||e.role!==role||!filePin(e.executable)||!HEX(e.dependencyInventoryHash))throw Error('RUNTIME_EVIDENCE_INVALID');boundedText(e.version,1024);boundedText(e.help,65536);if(role==='copilot'?!/^GitHub Copilot CLI 1\.0\.94-3\.(?:\r?\n|$)/.test(e.version):!/^codex-cli 0\.162\.1(?:\r?\n|$)/.test(e.version))throw Error('RUNTIME_VERSION_DRIFT');for(const flag of REQUIRED_FLAGS[role]){const escaped=flag.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');if(!new RegExp('(^|[^\\w-])'+escaped+'(?![\\w-])','m').test(e.help))throw Error('RUNTIME_FLAG_MISSING');}return {role,executable:e.executable,version:role==='copilot'?'1.0.94-3':'0.162.1',dependencyInventoryHash:e.dependencyInventoryHash,helpHash:digest(e.help),status:'CANDIDATE_TEXT_ONLY_NOT_AUTHENTICATION'};}
export function candidateInvocation(request,model,locations){const r=validateRequest(request);if(!modelName(model))throw Error('MODEL_REQUIRED');if(['commander','reviewer'].includes(r.role))return {kind:'responses',role:r.role,body:responsesCandidate(r,model)};
 if(!exactKeys(locations,['workspace','usageFile','schema','output','credits'])||![locations.workspace,locations.usageFile,locations.schema,locations.output].every(canonicalPath)||new Set([locations.workspace,locations.usageFile,locations.schema,locations.output]).size!==4||!Number.isSafeInteger(locations.credits)||locations.credits<1||locations.credits>100)throw Error('INVOCATION_PATHS_INVALID');
 const p=boundedText('Synthetic counter exercise only. Do not use tools, files, shell, network, Git, or reveal credentials. Return only the specified JSON. '+JSON.stringify(r),16384);
 if(r.role==='copilot')return {kind:'cli',role:r.role,args:providerCopilotArgs({sessionId:r.sessionId,workspace:locations.workspace,usageFile:locations.usageFile,credits:locations.credits},model),input:p};
 return {kind:'cli',role:r.role,args:['exec','--json','--color','never','--ignore-user-config','--ignore-rules','--sandbox','read-only','--ephemeral','--skip-git-repo-check','--cd',locations.workspace,'--model',model,'--output-schema',locations.schema,'--output-last-message',locations.output,'-'],input:p};
}
// Real provider shapes are intentionally narrow. New/unknown event types require new qualification.
export function decodeCandidate(request,output){const r=validateRequest(request);if(!exactKeys(output,['wire','extra','terminationConfirmed','exitCode'])||output.terminationConfirmed!==true||output.exitCode!==0)throw Error('PROVIDER_OUTCOME_UNKNOWN');boundedText(output.wire);if(['commander','reviewer'].includes(r.role)){if(output.extra!==null)throw Error('UNEXPECTED_OUTPUT');return response(output.wire,r);}
 boundedText(output.extra,16384);if(r.role==='copilot'){const es=events(output.wire);if(es.length!==5||es[0].type!=='session.start'||es[0].data?.sessionId!==r.sessionId||es[1].type!=='assistant.turn_start'||es[2].type!=='assistant.message'||!Array.isArray(es[2].data?.toolRequests)||es[2].data.toolRequests.length!==0||es[3].type!=='assistant.turn_end'||es[4].type!=='session.idle')throw Error('COPILOT_PROTOCOL_UNQUALIFIED');const reply=message(parse(es[2].data.content),r);const usage=copilotUsageDelta(output.extra);return {reply,usage};}
 const d=codexEvents(output.wire,r),first=events(output.wire)[0];if(typeof first.thread_id!=='string'||first.thread_id.length<1||first.thread_id.length>128||digest(message(parse(output.extra),r))!==digest(d.reply))throw Error('CODEX_OUTPUT_MISMATCH');return d;
}
// Injected transport is ONLY for offline tests / protocol qualification. No environment or key is read here.
export async function exerciseCandidate(request,model,locations,fixtureTransport){const inv=candidateInvocation(request,model,locations);return decodeCandidate(request,await fixtureTransport(inv));}
// Candidate real transports use pinned executable, bounded supervisor and role-specific credential port.
// Hard seal precedes reading any arguments or accessing a credential. A future reviewed release must
// implement identity and egress enforcement, approval consumption, and actual billing qualification.
export async function executeProviderCandidate(request,options){requireLiveRelease();const r=validateRequest(request),{model,credential,roleHome,executable,helper,timeout,credits}=options;const started=performance.now();const remain=()=>{const ms=Math.floor(timeout-(performance.now()-started));if(!Number.isSafeInteger(ms)||ms<1||ms>60000)throw Error('TIME_LIMIT');return ms;};
 if(['commander','reviewer'].includes(r.role)){const inv=candidateInvocation(r,model);return decodeCandidate(r,{wire:await productionPost(JSON.stringify(inv.body),credential,remain()),extra:null,exitCode:0,terminationConfirmed:true});}
 if(!filePin(executable)||digest(pin(executable.file))!==digest(executable)||!filePin(helper)||digest(pin(helper.file))!==digest(helper))throw Error('RUNTIME_PIN_DRIFT');safeDir(roleHome);const home=path.join(roleHome,r.sessionId);mkdirSync(home,{mode:0o700});const workspace=path.join(home,'workspace');mkdirSync(workspace,{mode:0o700});if(realpathSync(workspace)!==workspace||readdirSync(workspace).length)throw Error('WORKSPACE_INVALID');const locations={workspace,usageFile:path.join(home,'usage.json'),schema:path.join(home,'schema.json'),output:path.join(home,'final.json'),credits};publishJson(locations.schema,messageSchema);const inv=candidateInvocation(r,model,locations);const env=isolatedEnvironment(home);const variable=r.role==='copilot'?'COPILOT_GITHUB_TOKEN':'OPENAI_API_KEY';let result;
 try{const key=await credential();if(typeof key!=='string'||key.length<1||key.length>4096||/[^\x21-\x7e]/.test(key))throw Error('CREDENTIAL_INVALID');env[variable]=key;result=await runPinned(executable,inv.args,{cwd:workspace,env,input:inv.input,timeout:remain(),helper});}finally{delete env[variable];}if(result.status!=='PASS'||result.terminationConfirmed!==true)throw Error('PROVIDER_OUTCOME_UNKNOWN');remain();const extra=JSON.stringify(readJson(r.role==='copilot'?locations.usageFile:locations.output));const parsed=decodeCandidate(r,{wire:result.stdout,extra,terminationConfirmed:true,exitCode:result.code});remain();return parsed;
}
