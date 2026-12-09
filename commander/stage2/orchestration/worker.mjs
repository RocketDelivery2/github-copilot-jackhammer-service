import {decode} from '../bridge/protocol.mjs';
import {SCENARIOS,validateRequest} from './contracts.mjs';
import {encodeFixture} from './adapters.mjs';
try{const [scenario,...extra]=process.argv.slice(2);if(extra.length||!SCENARIOS.includes(scenario))throw Error('SCENARIO_INVALID');let n=0;const chunks=[];for await(const c of process.stdin){n+=c.length;if(n>16384)throw Error('REQUEST_LIMIT');chunks.push(c);}const r=validateRequest(JSON.parse(decode(Buffer.concat(chunks))));if(scenario==='ambiguous'&&r.role==='copilot')throw Error('SIMULATED_FAILURE');if(scenario==='timeout'&&r.role==='copilot')await new Promise(resolve=>setTimeout(resolve,10000));process.stdout.write(JSON.stringify(encodeFixture(r,scenario)));}catch{process.stderr.write('FIXTURE_WORKER_BLOCKED\n');process.exitCode=1;}
