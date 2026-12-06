// Integer microdollars; reservations never refunded after ambiguous outcomes.
export class Budget {
 constructor(cents){if(!Number.isSafeInteger(cents)||cents<1||cents>1000)throw Error('BUDGET_LIMIT');this.limit=cents*10000;this.total=0;this.pending=new Map();this.used=new Set();}
 reserve(id,micro){if(this.used.has(id)||!Number.isSafeInteger(micro)||micro<1||this.total+micro>this.limit)throw Error('BUDGET_LIMIT');this.used.add(id);this.pending.set(id,micro);this.total+=micro;}
 settle(id,micro){const reserved=this.pending.get(id);if(reserved===undefined||!Number.isSafeInteger(micro)||micro<0)throw Error('USAGE_UNKNOWN');if(micro>reserved){this.total+=micro-reserved;this.pending.delete(id);throw Error('BUDGET_OVERRUN');}this.total-=reserved-micro;this.pending.delete(id);}
}
export function tokenCost(u,rates){if(![u.input,u.output,rates.inputMicroPerMillion,rates.outputMicroPerMillion].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('USAGE_UNKNOWN');const n=(BigInt(u.input)*BigInt(rates.inputMicroPerMillion)+BigInt(u.output)*BigInt(rates.outputMicroPerMillion)+999999n)/1000000n;if(n>BigInt(Number.MAX_SAFE_INTEGER))throw Error('USAGE_UNKNOWN');return Number(n);}
