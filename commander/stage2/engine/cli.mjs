import {runFixture,verifyLedger} from './engine.mjs';
const [git,output,...extra]=process.argv.slice(2);
try{if(!git||!output||extra.length)throw Error('USAGE: node engine/cli.mjs ABSOLUTE_GIT NEW_LEDGER_DIRECTORY');const r=runFixture({git,output});console.log(JSON.stringify(r,null,2));console.log(JSON.stringify(verifyLedger(output),null,2));process.exitCode=r.status==='FIXTURE_PASS'?0:2;}catch(e){console.error(e.message);process.exitCode=1;}
