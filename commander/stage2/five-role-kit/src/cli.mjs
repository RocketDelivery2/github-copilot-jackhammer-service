import path from 'node:path';
import { parseArgs } from 'node:util';
import { lstatSync } from 'node:fs';
import { createLedger, exclusiveJson, verifyLedger } from './ledger.mjs';
import { runPilot } from './controller.mjs';
import { SCENARIOS } from './mock-agents.mjs';
try {
  const {values}=parseArgs({options:{scenario:{type:'string',default:'converge'},output:{type:'string'},verify:{type:'string'},help:{type:'boolean'}},strict:true});
  if(values.help){console.log('Offline only: node src/cli.mjs --scenario converge --output <new-run-directory>\nVerify: node src/cli.mjs --verify <run-directory>\nScenarios: '+SCENARIOS.join(', '));}
  else if(values.verify){if(values.output)throw new Error('Verification cannot create a run');const v=verifyLedger(path.resolve(values.verify));console.log(JSON.stringify(v,null,2));if(!v.complete)process.exitCode=3;}
  else {
    if(!values.output||!SCENARIOS.includes(values.scenario))throw new Error('Require --output and a known mock scenario');
    const dir=path.resolve(values.output), parent=path.dirname(dir), stat=lstatSync(parent);
    if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('Output parent must be an existing real directory');
    const ledger=createLedger(dir);
    const result=runPilot({scenario:values.scenario,ledger});
    exclusiveJson(path.join(dir,'summary.json'),result);
    console.log(JSON.stringify(result,null,2));if(result.status!=='MOCK_PASS')process.exitCode=2;
  }
} catch(e){console.error('PILOT_ERROR: '+(e instanceof Error?e.message:'unknown'));process.exitCode=1;}
