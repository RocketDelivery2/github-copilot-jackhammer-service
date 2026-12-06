import path from 'node:path';
import {digest} from '../src/policy.mjs';
import {requireLiveRelease,newPlan,approvalPhrase} from './gate.mjs';
import {contextDigest,monitor} from './exchange.mjs';
import {runProductionFixture} from './fixture.mjs';
import {runProduction,runProviderBroker,validateBindings} from './production.mjs';
import {publishJson,readJson} from './mailbox.mjs';
const [mode,...a]=process.argv.slice(2);
const notify=e=>console.log(`${e.role.toUpperCase()}: ${JSON.stringify(e.data)}`);
try{
 if(mode==='--fixture'&&(a.length===1||a.length===2)){const r=await runProductionFixture({output:a[0],helper:a[1],notify});console.log(JSON.stringify(r,null,2));console.log(JSON.stringify(monitor(a[0]),null,2));process.exitCode=r.status==='PILOT_FIXTURE_PASS'?0:2;}
 else if(mode==='--inspect'&&a.length===1){const r=monitor(a[0]);console.log(JSON.stringify(r,null,2));process.exitCode=r.verification.complete?0:3;}
 else if(mode==='--prepare'&&a.length===3){const config=readJson(a[0]),bindings=validateBindings(readJson(a[1]));const plan=newPlan({...config,contextDigest,bindingsDigest:digest(bindings)});if(!path.isAbsolute(a[2]))throw Error('OUTPUT_PATH');publishJson(a[2],plan);console.log(JSON.stringify({status:'DRAFT_NOT_AUTHORIZED',planDigest:digest(plan),phrase:approvalPhrase(plan),release:'LIVE_EXECUTION_DISABLED_V060'},null,2));}
 else if(mode==='--live'){requireLiveRelease();if(a.length!==5)throw Error('LIVE_ARGS');await runProduction({planFile:a[0],approvalFile:a[1],bindingsFile:a[2],expectedBindingsDigest:a[3],output:a[4],notify});}
 else if(mode==='--broker'){requireLiveRelease();if(a.length!==5)throw Error('BROKER_ARGS');await runProviderBroker({role:a[0],planFile:a[1],approvalFile:a[2],bindingsFile:a[3],expectedBindingsDigest:a[4]});}
 else throw Error('USAGE: --fixture NEW_LEDGER [JOB_HELPER] | --inspect LEDGER | --prepare CONFIG BINDINGS NEW_PLAN; live/broker sealed');
}catch(e){console.error(/^[A-Z_0-9: ]{1,120}$/.test(e.message)?e.message:'OPERATION_BLOCKED');process.exitCode=1;}
