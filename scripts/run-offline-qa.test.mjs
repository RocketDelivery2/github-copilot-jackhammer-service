import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { link, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  buildChildEnvironment,
  buildReport,
  isWorktreeClean,
  MAX_CAPTURE_BYTES,
  projectMetrics,
  readTestTotals,
  resolveSourceCommit,
  runTests,
  writeReportFile,
} from './run-offline-qa.mjs';

const VALID_SHA = 'a'.repeat(40);
const DIFFERENT_SHA = 'b'.repeat(40);
const TAP_TOTALS = '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n';

test('offline QA runner emits schema v3 with fixture-scoped metrics only', () => {
  const report = buildReport(validRunInput());

  assert.equal(report.success, true);
  assert.equal(report.schemaVersion, 3);
  assert.equal(report.providerCalls.fakeFixtureInvocations, 12);
  assert.equal(report.providerCalls.realProviderCallsObserved, null);
  assert.equal(report.githubMutations.fixtureMutationAdaptersSupplied, false);
  assert.equal(report.githubMutations.processWriteCallsObserved, null);
  assert.equal(Object.hasOwn(report, 'githubMutationCounts'), false);
});

test('offline QA runner rejects missing or malformed metrics and TAP totals', () => {
  assert.equal(projectMetrics(null), null);
  assert.equal(projectMetrics({ fixtureVersion: 3 }), null);
  assert.deepEqual(readTestTotals('not TAP totals'), {
    tests: 0,
    passed: 0,
    failed: 1,
    cancelled: 0,
    skipped: 0,
  });
  assert.deepEqual(readTestTotals('# tests 2\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n'), {
    tests: 0,
    passed: 0,
    failed: 1,
    cancelled: 0,
    skipped: 0,
  });

  const missingMetrics = buildReport({ ...validRunInput(), rawMetrics: null });
  assert.equal(missingMetrics.gates.fixtureMetricsAvailable, false);
  assert.equal(missingMetrics.success, false);

  const malformedTotals = buildReport({
    ...validRunInput(),
    childResult: { code: 0, stdout: 'not TAP totals', stderr: '' },
  });
  assert.equal(malformedTotals.gates.testSuitePassed, false);
  assert.equal(malformedTotals.success, false);
});

test('offline QA runner fails closed when the test child fails to start or exits unsuccessfully', async () => {
  const spawnError = await runTests({}, {
    spawnChild: () => fakeChild((child) => {
      const error = Object.assign(new Error('injected spawn error'), { code: 'ENOENT' });
      child.emit('error', error);
    }),
    testFiles: [],
  });
  assert.equal(spawnError.code, 1);
  assert.match(spawnError.stderr, /OFFLINE_QA_RUNNER_ERROR:ENOENT/);

  const nonzeroExit = await runTests({}, {
    spawnChild: () => fakeChild((child) => child.emit('close', 2)),
    testFiles: [],
  });
  assert.equal(nonzeroExit.code, 2);
  const failedReport = buildReport({ ...validRunInput(), childResult: nonzeroExit });
  assert.equal(failedReport.gates.testSuitePassed, false);
  assert.equal(failedReport.success, false);
});

test('offline QA runner fails closed when captured child output exceeds its bound', async () => {
  let childWasKilled = false;
  const result = await runTests({}, {
    spawnChild: () => fakeChild((child) => {
      child.stdout.emit('data', Buffer.alloc(MAX_CAPTURE_BYTES + 1));
      child.emit('close', null);
    }, () => {
      childWasKilled = true;
    }),
    testFiles: [],
  });

  assert.equal(childWasKilled, true);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /OFFLINE_QA_OUTPUT_LIMIT_EXCEEDED/);
  assert.equal(buildReport({ ...validRunInput(), childResult: result }).success, false);
});

test('offline QA runner rejects invalid or stale source commits', () => {
  const invalid = resolveSourceCommit(VALID_SHA, { candidate: 'not-a-commit' });
  assert.equal(invalid.valid, false);
  assert.equal(invalid.errorCode, 'INVALID_SOURCE_SHA');

  const stale = resolveSourceCommit(VALID_SHA, {
    candidate: DIFFERENT_SHA,
    execFile(_command, args) {
      if (args[0] === 'cat-file') {
        return '';
      }
      throw Object.assign(new Error('not an ancestor'), { code: 'NOT_ANCESTOR' });
    },
  });
  assert.equal(stale.valid, false);
  assert.equal(stale.errorCode, 'NOT_ANCESTOR');

  const report = buildReport({
    ...validRunInput(),
    sourceCommit: stale,
    sourceCommitAfter: stale,
  });
  assert.equal(report.gates.sourceCommitResolved, false);
  assert.equal(report.gates.sourceShaStable, false);
  assert.equal(report.success, false);
});

test('offline QA runner rejects a dirty source worktree', () => {
  assert.equal(isWorktreeClean({ execFile: () => ' M src/user-change.ts\n' }), false);

  const report = buildReport({ ...validRunInput(), worktreeCleanBefore: false });
  assert.equal(report.gates.sourceWorktreeClean, false);
  assert.equal(report.success, false);
});

test('offline QA child environment excludes inherited credentials and provider keys', () => {
  const environment = buildChildEnvironment('metrics-path', 'guard-path', {
    PATH: 'path-value',
    GITHUB_TOKEN: 'placeholder-token',
    OPENAI_API_KEY: 'placeholder-provider-key',
    ANTHROPIC_API_KEY: 'placeholder-provider-key',
    SystemRoot: 'system-root',
  });

  assert.deepEqual(environment, {
    PATH: 'path-value',
    NODE_ENV: 'test',
    NODE_OPTIONS: `--import=${pathToFileURL(path.resolve('guard-path')).href}`,
    JACKHAMMER_OFFLINE_QA_METRICS_FILE: 'metrics-path',
    SystemRoot: 'system-root',
  });
});

test('offline QA report creation refuses existing files and aliases', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'jackhammer-offline-report-test-'));
  try {
    const sentinelPath = path.join(directory, 'sentinel.txt');
    const existingPath = path.join(directory, 'existing-report.json');
    const aliasPath = path.join(directory, 'aliased-report.json');
    await writeFile(sentinelPath, 'preserve-sentinel', 'utf8');
    await writeFile(existingPath, 'preserve-existing', 'utf8');
    if (process.platform === 'win32') {
      await link(sentinelPath, aliasPath);
    } else {
      await symlink(sentinelPath, aliasPath, 'file');
    }

    await assert.rejects(writeReportFile(existingPath, { success: true }), (error) => (
      error?.code === 'EEXIST' || error?.code === 'ELOOP'
    ));
    await assert.rejects(writeReportFile(aliasPath, { success: true }), (error) => (
      error?.code === 'EEXIST' || error?.code === 'ELOOP'
    ));
    assert.equal(await readFile(sentinelPath, 'utf8'), 'preserve-sentinel');
    assert.equal(await readFile(existingPath, 'utf8'), 'preserve-existing');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function validRunInput() {
  const childResult = {
    code: 0,
    stdout: TAP_TOTALS,
    stderr: [
      'OFFLINE_QA_GUARD_PROBE:123:1',
      'OFFLINE_QA_EXPECTED_NETWORK_ATTEMPT:fetch:123:1',
      'OFFLINE_QA_NETWORK_ATTEMPT:fetch:123:1',
      'OFFLINE_QA_SCENARIO_RESULT:network-negative-probes:passed',
      'OFFLINE_QA_SCENARIO_RESULT:worker-thread-creation-blocked:passed',
    ].join('\n'),
  };
  const scenarioOutcomes = Object.fromEntries([
    'knights-success-determinism-redaction',
    'knights-partial-failure-isolation',
    'knights-error-normalization',
    'knights-invalid-charter-zero-calls',
    'automation-queue-capacity-dependencies-duplicate-completion',
    'automation-manual-gate-no-write-authority',
    'automation-idempotent-retry-recovery',
  ].map((id) => [id, 'passed']));

  return {
    childResult,
    rawMetrics: {
      fixtureVersion: 3,
      fakeProviderCalls: 12,
      providerRequestsObserved: 12,
      requestBoundsViolations: 0,
      productionRegistrySelections: 0,
      invalidCharterRegistrySelections: 0,
      invalidCharterAdapterCalls: 0,
      mockPlannerCalls: 4,
      mockCodexCalls: 5,
      mockCopilotCalls: 1,
      noWritePortsExposed: true,
      providerHumanDecisionPending: true,
      scenarioOutcomes,
      errorOutcomes: {
        partialFailureNormalized: true,
        timeoutNormalized: true,
        adapterExceptionNormalized: true,
        partialHealthyProviderResultsPreserved: true,
        healthyProviderPreservedAfterErrors: true,
      },
      recoveryOutcomes: {
        transientFailureObserved: true,
        retryAttempts: 2,
        retrySucceeded: true,
        replayDidNotRepeat: true,
        completedWorkItems: 1,
      },
    },
    repositorySha: VALID_SHA,
    repositoryShaAfter: VALID_SHA,
    sourceCommit: { sha: VALID_SHA, valid: true, errorCode: null },
    sourceCommitAfter: { sha: VALID_SHA, valid: true, errorCode: null },
    worktreeCleanBefore: true,
    worktreeCleanAfter: true,
    platform: 'win32',
    architecture: 'x64',
    nodeVersion: 'v22.0.0',
  };
}

function fakeChild(schedule, onKill = () => undefined) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {
    onKill();
    return true;
  };
  process.nextTick(() => schedule(child));
  return child;
}
