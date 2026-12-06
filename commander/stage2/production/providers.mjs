import path from 'node:path';
import {mkdirSync,readdirSync,realpathSync,existsSync} from 'node:fs';
import {digest} from '../src/policy.mjs';
import {productionPost} from '../bridge/http.mjs';
import {response,copilotEvents} from '../bridge/protocol.mjs';
import {copilotArgs,copilotUsageDelta} from '../bridge/adapters.mjs';
import {runPinned,isolatedEnvironment} from '../bridge/process.mjs';
import {makeBody,makePrompt,validateRequest,validateReply} from './exchange.mjs';
import {requireLiveRelease} from './gate.mjs';
import {readJson} from './mailbox.mjs';
export function providerCopilotArgs(o,model){if(typeof model!=='string'||! /^[A-Za-z0-9._-]{1,100}$/.test(model)||model==='auto')throw Error('MODEL_INVALID');return copilotArgs(o).map(x=>x==='--deny-tool=shell,write,url,memory'?'--deny-tool=read,shell,write,url,memory':x).concat(['--model',model,'--secret-env-vars=COPILOT_GITHUB_TOKEN','--no-color','--log-level','none']);}
// Both implementations are called by the same request/reply port used by offline fixtures.
// No key, executable, environment, or transport can be reached in the sealed release.
export async function executeProvider({plan,binding,jobHelper,copilotExecutable,credential},request,timeout){requireLiveRelease();validateRequest(request);if(request.runId!==plan.runId)throw Error('RUN_DRIFT');if(request.role==='commander'){const r=response(await productionPost(makeBody(request,plan.commanderModel),credential,timeout),request.assignment);return validateReply({requestDigest:digest(request),...r},request);}
 if(request.role!=='copilot')throw Error('ROLE_INVALID');const home=path.join(binding.home,request.sessionId);mkdirSync(home,{mode:0o700});const workspace=path.join(home,'workspace');mkdirSync(workspace,{mode:0o700});if(realpathSync(workspace)!==workspace||readdirSync(workspace).length)throw Error('WORKSPACE_INVALID');const usageFile=path.join(home,'usage.json'),env=isolatedEnvironment(home);const started=performance.now(),remaining=()=>{const n=Math.floor(timeout-(performance.now()-started));if(n<1)throw Error('TIME_LIMIT');return n;};
 const version=await runPinned(copilotExecutable,['--no-auto-update','--version'],{cwd:workspace,env,timeout:remaining(),helper:jobHelper});if(version.status!=='PASS'||version.terminationConfirmed!==true||!/^GitHub Copilot CLI 1\.0\.94-3\.(?:\r?\n|$)/.test(version.stdout))throw Error('COPILOT_VERSION_DRIFT');if(existsSync(usageFile))throw Error('OUTPUT_EXISTS');
 const key=await credential();if(typeof key!=='string'||key.length<1||key.length>4096||/[\x00-\x20]/.test(key))throw Error('CREDENTIAL_INVALID');env.COPILOT_GITHUB_TOKEN=key;
 let r;try{r=await runPinned(copilotExecutable,providerCopilotArgs({sessionId:request.sessionId,workspace,usageFile,credits:plan.copilotCredits},plan.copilotModel),{cwd:workspace,env,input:makePrompt(request),timeout:remaining(),helper:jobHelper});}finally{delete env.COPILOT_GITHUB_TOKEN;}
 if(r.status!=='PASS'||r.terminationConfirmed!==true)throw Error('COPILOT_OUTCOME_UNKNOWN');const reply=copilotEvents(r.stdout,request.assignment,request.sessionId),usage=copilotUsageDelta(JSON.stringify(readJson(usageFile)),0);return validateReply({requestDigest:digest(request),reply,usage},request);
}
