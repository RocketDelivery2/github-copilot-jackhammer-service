import { createHash } from 'node:crypto';

export const POLICY = Object.freeze({
  mode: 'OFFLINE_MOCK_ONLY', maxIterations: 5, maxDurationMs: 7_200_000,
  proposedBudgetCents: 1000, actualApiCalls: 0,
});
// Historical reference supplied by operator conversation, not a live Git query.
export const FIXTURE = Object.freeze({
  repository: 'RocketDelivery2/github-copilot-jackhammer-service', repositoryId: 1236481916,
  main: 'cbd6b4cecf5fba3b9cea2d469ea985223e222fc6', pr: 311,
  head: '987a95cb285882ad2caf0e9b363b0adcab7e3d8e', branch: 'chatgpt/jh-agent-reporting-001',
  cycle: 'JH-R018', source: 'HISTORICAL_FIXTURE_NOT_LIVE_VERIFIED',
});
export const REQUIREMENTS = Object.freeze(['CONTENT_APPROVAL','OPERATOR_BOUNDARY_MODEL','TRUSTED_HELPER_MODEL','PROCESS_TERMINATION_MODEL','SNAPSHOT_MODEL']);
export const ALLOWED_FILES = Object.freeze(['src/reporting/publish-agent-report.ts','src/reporting/publish-agent-report-core.ts','src/reporting/trusted-git.ts','src/reporting/trusted-git.test.ts','src/reporting/publish-agent-report.entrypoint.test.ts','.github/docs/agent-report-publisher.md']);
export const FORBIDDEN = Object.freeze(['LIVE_API','LIVE_AGENT_DISPATCH','GIT_WRITE','PUSH','PUBLISH_REPORT','APPROVE_PR','MERGE_PR','CHANGE_SETTINGS','MODIFY_MONITOR','ADVANCE_CYCLE','PRODUCTION_DEPLOYMENT']);
export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
  return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
}
export const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
export const candidateId = (parent, iteration, changes) => 'mock:'+digest({parent,iteration,changes});
export const same = (a,b) => canonical(a) === canonical(b);
export function exactKeys(obj, keys) { return obj !== null && typeof obj === 'object' && !Array.isArray(obj) && same(Object.keys(obj).sort(), [...keys].sort()); }
export function boundedLimits(limits = {}) {
  if (!limits || typeof limits !== 'object' || Array.isArray(limits) || Object.keys(limits).some(k=>!['maxIterations','maxDurationMs','proposedBudgetCents'].includes(k))) throw new Error('Unknown limit');
  const out = {...POLICY,...limits};
  for (const k of ['maxIterations','maxDurationMs','proposedBudgetCents']) if (!Number.isSafeInteger(out[k]) || out[k]<1 || out[k]>POLICY[k]) throw new Error('Limit outside authorized bounds: '+k);
  return Object.freeze(out);
}
