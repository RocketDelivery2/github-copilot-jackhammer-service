import path from 'node:path';
import {openSync,writeFileSync,closeSync,fsyncSync} from 'node:fs';
import {pin} from '../bridge/process.mjs';
import {requireLiveRelease} from '../production/gate.mjs';
import {runFixture,safeDir} from './controller.mjs';
import {inspect,dashboard,requestStop} from './monitor.mjs';
import {verifyBaseline,prepareDraft} from './deployment.mjs';
import {HEX} from './contracts.mjs';
const [mode,...args]=process.argv.slice(2),out=x=>console.log(JSON.stringify(x,null,2));
function html(dir,file){safeDir(path.dirname(file));if(!path.isAbsolute(file)||path.normalize(file)!==file)throw Error('OUTPUT_PATH');const content=dashboard(inspect(dir)),fd=openSync(file,'wx',0o600);try{writeFileSync(fd,content);fsyncSync(fd);}finally{closeSync(fd);}return {status:'DASHBOARD_SNAPSHOT_WRITTEN',file};}
try{if(['--live','--broker','--activate','--stage-credential','--resume'].includes(mode))requireLiveRelease();
 if(mode==='--fixture'&&[1,3].includes(args.length)){let helper;if(args.length===3){if(!HEX(args[2]))throw Error('HELPER_PIN_REQUIRED');helper=pin(args[1]);if(helper.hash!==args[2])throw Error('HELPER_PIN_DRIFT');}const r=await runFixture({output:args[0],helper,notify:e=>console.log(`${e.type} ${e.data.id??e.data.phase??e.data.status??''}`)});out(r);if(r.status!=='ORCHESTRATION_FIXTURE_PASS')process.exitCode=2;}
 else if(mode==='--inspect'&&args.length===1){const v=inspect(args[0]);out(v);if(!v.terminal||v.terminal.status!=='ORCHESTRATION_FIXTURE_PASS')process.exitCode=3;}
 else if(mode==='--watch'&&args.length===1){const start=Date.now();let last=0;while(Date.now()-start<610000){const v=inspect(args[0]);if(v.records!==last){out({records:v.records,value:v.value,dispatchAttempts:v.dispatchAttempts,settled:v.settledDispatches,terminal:v.terminal,stopRequested:v.stopRequested});last=v.records;}if(v.terminal){if(v.terminal.status!=='ORCHESTRATION_FIXTURE_PASS')process.exitCode=3;break;}await new Promise(r=>setTimeout(r,500));}if(!inspect(args[0]).terminal)process.exitCode=3;}
 else if(mode==='--dashboard'&&args.length===2)out(html(...args));
 else if(mode==='--stop'&&args.length===1)out(requestStop(args[0]));
 else if(mode==='--verify-deployment'&&args.length===3)out(verifyBaseline(...args));
 else if(mode==='--draft'&&args.length===5)out(prepareDraft({root:args[0],manifestHash:args[1],qualificationHash:args[2],releaseHash:args[3],output:args[4]}));
 else throw Error('USAGE_INVALID');
}catch(e){console.error(/^[A-Z_0-9]{1,100}$/.test(e.message)?e.message:'ORCHESTRATION_BLOCKED');process.exitCode=1;}
