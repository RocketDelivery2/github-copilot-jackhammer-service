import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { renderAgentReport, type AgentReportFields, type ReportAgent } from './report-document.js';
import {
  isPublicationConfirmation,
  publicationConfirmation,
  captureReportOnce,
  runPublisherEntrypoint,
  type PublisherEntrypointDependencies,
} from './publish-agent-report.js';
import type { PublicationSnapshot, PublishResult } from './publish-agent-report-core.js';

const MAIN = 'a'.repeat(40);
const REPORT_BRANCH = 'b'.repeat(40);

function report(agent: ReportAgent, taskId: string, utc: string, work = 'Captured content.') {
  const fields: AgentReportFields = {
    AGENT: agent,
    TASK_ID: taskId,
    UTC: utc,
    REPOSITORY: 'RocketDelivery2/github-copilot-jackhammer-service',
    OBSERVED_MAIN_SHA: MAIN,
    SOURCE_REFS: 'offline test fixture',
    WORK_COMPLETED: work,
    TESTS: 'offline',
    CI: 'not run',
    CODE_CHANGES: 'none',
    GITHUB_MUTATIONS: 'none',
    VERDICT: 'PASS',
    BLOCKERS: 'none',
    UNKNOWNS: 'none',
    NEXT_ACTION: 'review',
    EVIDENCE_LINKS: 'https://github.com/RocketDelivery2/github-copilot-jackhammer-service',
  };
  return renderAgentReport(fields);
}

function harness(options: {
  source?: string;
  taskId?: string;
  agent?: ReportAgent;
  snapshot?: PublicationSnapshot;
  answer?: (confirmation: string) => string;
  unchanged?: boolean;
  destination?: boolean;
} = {}) {
  const sourceText = options.source ?? report(options.agent ?? 'grok', options.taskId ?? 'JH-R018-ENTRY', '2026-12-04T06:00:00Z');
  const snapshot = options.snapshot ?? { mainSha: MAIN, reportBranchSha: null, taskAlreadyPublished: false };
  const state = { ref: 'b'.repeat(40), reads: 0, publications: 0, prompted: 0, revisionApproved: false, publishedBytes: '' };
  const dependencies: PublisherEntrypointDependencies = {
    interactive: true,
    verifyDestination: async () => options.destination === false
      ? { ok: false, code: 'DESTINATION_UNVERIFIED', message: 'unavailable' }
      : { ok: true },
    readReport: async () => {
      state.reads += 1;
      return {
        bytes: Buffer.from(sourceText, 'utf8'),
        unchanged: async () => options.unchanged !== false,
      };
    },
    inspect: async () => ({ ok: true, snapshot }),
    confirm: async prompt => {
      state.prompted += 1;
      return options.answer ? options.answer(prompt.confirmation) : prompt.confirmation;
    },
    publish: async (_agent, _taskId, prepared, _observed, revisionApproved) => {
      state.publications += 1;
      state.revisionApproved = revisionApproved;
      state.publishedBytes = prepared.text;
      state.ref = 'c'.repeat(40);
      const result: PublishResult = {
        ok: true,
        agent: 'grok',
        branch: 'jh-agent-report-grok',
        commit: 'c'.repeat(40),
        latestPath: 'agent-reports/grok/latest.md',
        historyPath: 'agent-reports/grok/history/report.md',
        commitUrl: null,
        latestUrl: null,
        observedMainSha: MAIN,
        currentMainSha: MAIN,
        reconciliationRequired: false,
      };
      return result;
    },
  };
  return { dependencies, state, sourceText, snapshot };
}

const args = { agent: 'grok', taskId: 'JH-R018-ENTRY', file: 'selected-report.md' };

test('declines changed content, changed UTC, incorrect digest, and incorrect identity without publishing', async () => {
  const baseline = harness();
  let expectedOldConfirmation = '';
  baseline.dependencies.confirm = async prompt => {
    expectedOldConfirmation = prompt.confirmation;
    return prompt.confirmation;
  };
  await runPublisherEntrypoint(args, baseline.dependencies);

  const cases = [
    harness({ source: report('grok', 'JH-R018-ENTRY', '2026-12-04T06:00:00Z', 'Modified body.') }),
    harness({ source: report('grok', 'JH-R018-ENTRY', '2026-12-04T06:01:00Z', 'Captured content.') }),
    harness({ answer: confirmation => confirmation.replace(/[0-9a-f]{64}/, '0'.repeat(64)) }),
    harness({ answer: confirmation => confirmation.replace(' 1236481916 grok ', ' 1236481916 codex ') }),
  ];
  cases[0].dependencies.confirm = async () => expectedOldConfirmation;
  cases[1].dependencies.confirm = async () => expectedOldConfirmation;
  for (const fixture of cases) {
    const result = await runPublisherEntrypoint(args, fixture.dependencies);
    assert.equal(result.ok, false);
    assert.equal(fixture.state.publications, 0);
    assert.equal(fixture.state.ref, 'b'.repeat(40));
    assert.equal(fixture.state.reads, 1);
  }
});

test('rejects report identity claims that do not match the caller-selected agent and task', async () => {
  for (const request of [
    { agent: 'codex', taskId: 'JH-R018-ENTRY', file: args.file },
    { agent: 'grok', taskId: 'JH-R018-OTHER', file: args.file },
  ]) {
    const fixture = harness();
    const result = await runPublisherEntrypoint(request, fixture.dependencies);
    assert.equal(result.ok, false);
    assert.equal(fixture.state.publications, 0);
    assert.equal(fixture.state.ref, 'b'.repeat(40));
    assert.equal(fixture.state.prompted, 0);
  }
});

test('requires distinct revision approval and rejects a declined revision without changing refs', async () => {
  const snapshot = { mainSha: MAIN, reportBranchSha: REPORT_BRANCH, taskAlreadyPublished: true };
  const declined = harness({ snapshot, answer: confirmation => confirmation.replace('PUBLISH-REVISION', 'PUBLISH') });
  const result = await runPublisherEntrypoint(args, declined.dependencies);
  assert.equal(result.ok, false);
  assert.equal(declined.state.publications, 0);
  assert.equal(declined.state.ref, 'b'.repeat(40));

  const approved = harness({ snapshot });
  const accepted = await runPublisherEntrypoint(args, approved.dependencies);
  assert.equal(accepted.ok, true);
  assert.equal(approved.state.revisionApproved, true);
  assert.equal(approved.state.publications, 1);
});

test('rejects source replacement after capture without rereading payload or publishing', async () => {
  const fixture = harness({ unchanged: false });
  const result = await runPublisherEntrypoint(args, fixture.dependencies);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'SOURCE_CHANGED');
  assert.equal(fixture.state.reads, 1);
  assert.equal(fixture.state.publications, 0);
  assert.equal(fixture.state.ref, 'b'.repeat(40));
});

test('detects replacement of the selected file after review without rereading its content', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'jh-report-capture-'));
  const file = path.join(root, 'selected.md');
  const original = report('grok', 'JH-R018-ENTRY', '2026-12-04T06:00:00Z');
  await writeFile(file, original, 'utf8');
  const fixture = harness();
  let reads = 0;
  fixture.dependencies.readReport = async selected => {
    reads += 1;
    return captureReportOnce(selected);
  };
  fixture.dependencies.confirm = async prompt => {
    await writeFile(file, report('grok', 'JH-R018-ENTRY', '2026-12-04T06:01:00Z', 'replaced after capture'), 'utf8');
    return prompt.confirmation;
  };
  try {
    const result = await runPublisherEntrypoint({ ...args, file }, fixture.dependencies);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, 'SOURCE_CHANGED');
    assert.equal(reads, 1);
    assert.equal(fixture.state.publications, 0);
    assert.equal(fixture.state.ref, 'b'.repeat(40));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejected approval and missing destination prevent all publication', async () => {
  const rejected = harness({ answer: () => 'NO' });
  const rejectedResult = await runPublisherEntrypoint(args, rejected.dependencies);
  assert.equal(rejectedResult.ok, false);
  assert.equal(rejected.state.publications, 0);
  assert.equal(rejected.state.ref, 'b'.repeat(40));

  const destination = harness({ destination: false });
  const destinationResult = await runPublisherEntrypoint(args, destination.dependencies);
  assert.equal(destinationResult.ok, false);
  assert.equal(destination.state.reads, 0);
  assert.equal(destination.state.prompted, 0);
  assert.equal(destination.state.publications, 0);
  assert.equal(destination.state.ref, 'b'.repeat(40));
});

test('revalidates destination identity after operator review and blocks a changed destination', async () => {
  const fixture = harness();
  let checks = 0;
  fixture.dependencies.verifyDestination = async () => {
    checks += 1;
    return checks === 1
      ? { ok: true }
      : { ok: false, code: 'DESTINATION_MISMATCH', message: 'changed' };
  };
  const result = await runPublisherEntrypoint(args, fixture.dependencies);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'DESTINATION_MISMATCH');
  assert.equal(checks, 2);
  assert.equal(fixture.state.reads, 1);
  assert.equal(fixture.state.publications, 0);
  assert.equal(fixture.state.ref, 'b'.repeat(40));
});

test('confirmation phrase is content-bound but is not an operator identity factor', async () => {
  const fixture = harness();
  let displayHadDigest = false;
  fixture.dependencies.confirm = async prompt => {
    displayHadDigest = prompt.confirmation.includes(prompt.prepared.sha256);
    assert.equal(isPublicationConfirmation(true, prompt.confirmation, prompt), true);
    return prompt.confirmation;
  };
  const result = await runPublisherEntrypoint(args, fixture.dependencies);
  assert.equal(result.ok, true);
  assert.equal(displayHadDigest, true);
  assert.equal(fixture.state.reads, 1);
  assert.equal(fixture.state.publishedBytes, `${fixture.sourceText.replace(/\n+$/g, '')}\n`);
});
