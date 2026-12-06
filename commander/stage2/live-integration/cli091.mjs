import {prepareFiveRoleDraft,verifyFiveRole} from './deployment091.mjs';
import {inventoryRuntime} from './runtime-inventory.mjs';
import {requireLiveRelease} from '../production/gate.mjs';
const [action,...args]=process.argv.slice(2);try{let r;if(['--live','--activate','--broker','--resume'].includes(action))requireLiveRelease();if(action==='--verify-five'&&args.length===3)r=verifyFiveRole(...args);else if(action==='--draft-five'&&args.length===5)r=prepareFiveRoleDraft(...args);else if(action==='--inventory-runtime'&&args.length===2)r=inventoryRuntime(...args);else throw Error('USAGE_INVALID');console.log(JSON.stringify(r,null,2));}catch(e){console.error(/^[A-Z_0-9]{1,100}$/.test(e.message)?e.message:'V091_BLOCKED');process.exitCode=1;}
