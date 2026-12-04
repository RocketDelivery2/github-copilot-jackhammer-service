import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const ROOT_DIR = process.cwd();
const SUITE_NAME = 'jackhammer-offline-qa';
const FIXTURE_VERSION = 2;
const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;
const FIXTURE_SCENARIO_IDS = [
  'knights-success-determinism-redaction',
  'knights-partial-failure-isolation',
  'knights-error-normalization',
  'knights-invalid-charter-zero-calls',
  'automation-queue-capacity-dependencies-duplicate-completion',
  'automation-manual-gate-no-write-authority',
  'automation-idempotent-retry-recovery',
];
const REQUIRED_SCENARIO_IDS = [...FIXTURE_SCENARIO_IDS, 'network-negative-probes'];
const TEST_FILES = [
  'src/qa/offline-acceptance.test.ts',
  'src/knights/round-one.test.ts',
  'src/knights/round-one-hardening.test.ts',
  'src/providers/providers.test.ts',
  'src/automation/automation.test.ts',
  'src/automation/mock-safety.test.ts',
  'src/orchestration/adapter.test.ts',
  'scripts/offline-network-guard.test.mjs',
];

const METRIC_FIELDS = [
  'fixtureVersion',
  'fakeProviderCalls',
  'providerRequestsObserved',
  'requestBoundsViolations',
  'productionRegistrySelections',
  'invalidCharterRegistrySelections',
  'invalidCharterAdapterCalls',
  'mockPlannerCalls',
  'mockCodexCalls',
  'mockCopilotCalls',
  'githubWritesObserved',
];

async function main() {
  const repositorySha = readRepositorySha();
  const sourceCommit = resolveSourceCommit(repositorySha);
  const worktreeCleanBefore = isWorktreeClean();
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'jackhammer-offline-qa-'));
  const metricsPath = path.join(tempDir, 'fixture-metrics.json');
  const guardPath = path.join(ROOT_DIR, 'scripts', 'offline-network-guard.mjs');
  const childEnvironment = buildChildEnvironment(metricsPath, guardPath);

  try {
    const childResult = await runTests(childEnvironment);
    let metrics = null;
    try {
      metrics = projectMetrics(JSON.parse(await readFile(metricsPath, 'utf8')));
    } catch {
      metrics = null;
    }

    const repositoryShaAfter = readRepositorySha();
    const sourceCommitAfter = resolveSourceCommit(repositoryShaAfter);
    const worktreeCleanAfter = isWorktreeClean();
    const worktreeClean = worktreeCleanBefore && worktreeCleanAfter;
    const output = `${childResult.stdout}\n${childResult.stderr}`;
    const network = readNetworkMarkers(output);
    const totals = readTestTotals(childResult.stdout);
    const scenarios = REQUIRED_SCENARIO_IDS.map((id) => ({
      id,
      outcome: metrics?.scenarioOutcomes[id] ?? network.scenarioOutcomes[id] ?? 'skipped',
    }));
    const scenarioTotals = {
      passed: scenarios.filter((scenario) => scenario.outcome === 'passed').length,
      failed: scenarios.filter((scenario) => scenario.outcome === 'failed').length,
      skipped: scenarios.filter((scenario) => scenario.outcome === 'skipped').length,
    };
    const failedAssertionIds = readFailedAssertionIds(childResult.stdout);
    if (totals.failed > 0 && failedAssertionIds.length === 0) {
      failedAssertionIds.push('offline-qa:test-runner-failure');
    }

    const gates = {
      testSuitePassed: childResult.code === 0
        && totals.failed === 0
        && totals.cancelled === 0
        && totals.skipped === 0,
      requiredScenariosPassed: scenarioTotals.passed === REQUIRED_SCENARIO_IDS.length,
      sourceCommitResolved: sourceCommit.valid,
      sourceShaStable: repositorySha === repositoryShaAfter
        && sourceCommit.sha === sourceCommitAfter.sha
        && sourceCommit.valid
        && sourceCommitAfter.valid,
      sourceWorktreeClean: worktreeClean,
      networkGuardProbePassed: network.guardProbesBlocked > 0,
      noUnexpectedNetworkAttempts:
        network.unexpectedAttemptsObserved === 0 && network.expectedBlockedAttemptsMatched,
      fixtureMetricsAvailable: metrics !== null,
      noProductionProviderRegistrySelection: metrics?.productionRegistrySelections === 0,
      expectedFakeProviderCallsObserved: metrics?.fakeProviderCalls === 12,
      providerRequestsBounded: metrics?.providerRequestsObserved === 12
        && metrics?.requestBoundsViolations === 0,
      invalidCharterBlockedBeforeProviderInvocation:
        metrics?.invalidCharterRegistrySelections === 0 && metrics?.invalidCharterAdapterCalls === 0,
      noGitHubWritesInFixtures:
        metrics?.githubWritesObserved === 0 && metrics?.noWritePortsExposed === true,
      fakeProviderOutputRemainsUnapproved: metrics?.providerHumanDecisionPending === true,
      mockAutomationExecuted: metrics?.mockPlannerCalls === 4
        && metrics?.mockCodexCalls === 5
        && metrics?.mockCopilotCalls === 1,
      providerErrorsNormalized: metrics?.errorOutcomes?.partialFailureNormalized === true
        && metrics?.errorOutcomes?.timeoutNormalized === true
        && metrics?.errorOutcomes?.adapterExceptionNormalized === true
        && metrics?.errorOutcomes?.partialHealthyProviderResultsPreserved === true
        && metrics?.errorOutcomes?.healthyProviderPreservedAfterErrors === true,
      retryRecoveryVerified: metrics?.recoveryOutcomes?.transientFailureObserved === true
        && metrics?.recoveryOutcomes?.retryAttempts === 2
        && metrics?.recoveryOutcomes?.retrySucceeded === true
        && metrics?.recoveryOutcomes?.replayDidNotRepeat === true
        && metrics?.recoveryOutcomes?.completedWorkItems === 1,
    };

    const realProviderCallsObserved = metrics !== null
      && metrics.productionRegistrySelections === 0
      && network.unexpectedAttemptsObserved === 0
      ? 0
      : null;
    const report = {
      schemaVersion: 2,
      suiteName: SUITE_NAME,
      fixtureVersion: FIXTURE_VERSION,
      sourceCommitSha: sourceCommit.sha,
      sourceCommitResolutionError: sourceCommit.errorCode,
      checkedOutCommitSha: repositorySha,
      repositorySha,
      platform: {
        os: process.platform,
        architecture: process.arch,
        nodeVersion: process.version,
      },
      worktreeClean,
      worktreeState: {
        cleanBeforeTest: worktreeCleanBefore,
        cleanAfterTest: worktreeCleanAfter,
      },
      totals,
      scenarioTotals,
      scenarios,
      failedAssertionIds,
      network,
      providerCalls: {
        fakeFixtureInvocations: metrics?.fakeProviderCalls ?? null,
        requestsObserved: metrics?.providerRequestsObserved ?? null,
        requestBoundsViolations: metrics?.requestBoundsViolations ?? null,
        realProviderCallsObserved,
        productionRegistrySelections: metrics?.productionRegistrySelections ?? null,
        scope: 'Fake count covers the explicit QA fixtures; provider unit tests use injected clients, and no provider credentials are passed to the test process.',
      },
      githubWritesObserved: metrics?.githubWritesObserved ?? null,
      githubMutationCounts: {
        issuePublication: 0,
        pullRequestApproval: 0,
        pullRequestMerge: 0,
        issueClosure: 0,
        branchDeletion: 0,
        observedTotal: metrics?.githubWritesObserved ?? null,
        scope: 'No GitHub mutation ports are exposed to the offline fixtures.',
      },
      automationCalls: {
        mockPlanner: metrics?.mockPlannerCalls ?? null,
        mockCodex: metrics?.mockCodexCalls ?? null,
        mockCopilot: metrics?.mockCopilotCalls ?? null,
      },
      errorOutcomes: metrics?.errorOutcomes ?? null,
      recoveryOutcomes: metrics?.recoveryOutcomes ?? null,
      gates,
      success: Object.values(gates).every(Boolean),
      qualification: 'Mock/local acceptance only; no production provider or GitHub integration is exercised.',
      unqualifiedAreas: [
        'Production provider integration and credentials are not exercised.',
        'Production GitHub reads, writes, and issue automation are not exercised.',
        'The network guard instruments Node fetch, HTTP(S)/HTTP2, DNS, TCP/TLS/UDP APIs and permits local IPC; it is not an OS-level sandbox for arbitrary native code or unpatched transports.',
        'GitHub Actions checkout, Node setup, and npm ci use normal runner network access before the offline test process starts.',
      ],
    };

    const reportDirectory = path.join(os.tmpdir(), SUITE_NAME);
    const reportPath = path.join(reportDirectory, `report-${sourceCommit.sha ?? repositorySha}.json`);
    await mkdir(reportDirectory, { recursive: true });
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`QA_REPORT_PATH=${reportPath}\n`);

    if (!report.success) {
      process.exitCode = 1;
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function buildChildEnvironment(metricsPath, guardPath) {
  const environment = {
    PATH: process.env.PATH ?? '',
    NODE_ENV: 'test',
    NODE_OPTIONS: `--import=${pathToFileURL(guardPath).href}`,
    JACKHAMMER_OFFLINE_QA_METRICS_FILE: metricsPath,
  };

  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']) {
    if (process.env[key]) {
      environment[key] = process.env[key];
    }
  }

  return environment;
}

function runTests(environment) {
  return new Promise((resolve) => {
    const testPaths = TEST_FILES.map((file) => path.resolve(ROOT_DIR, file));
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--test', '--test-reporter=tap', ...testPaths],
      {
        cwd: ROOT_DIR,
        env: environment,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    const stdoutChunks = [];
    const stderrChunks = [];
    let capturedBytes = 0;
    let overflow = false;

    const capture = (chunks, chunk) => {
      capturedBytes += chunk.length;
      if (capturedBytes > MAX_CAPTURE_BYTES) {
        overflow = true;
        child.kill();
        return;
      }

      chunks.push(chunk);
    };

    child.stdout.on('data', (chunk) => capture(stdoutChunks, chunk));
    child.stderr.on('data', (chunk) => capture(stderrChunks, chunk));
    child.once('error', (error) => {
      resolve({
        code: 1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: `${Buffer.concat(stderrChunks).toString('utf8')}\nOFFLINE_QA_RUNNER_ERROR:${error.code ?? error.name}`,
      });
    });
    child.once('close', (code) => {
      resolve({
        code: overflow ? 1 : code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: `${Buffer.concat(stderrChunks).toString('utf8')}${overflow ? '\nOFFLINE_QA_OUTPUT_LIMIT_EXCEEDED\n' : ''}`,
      });
    });
  });
}

function readRepositorySha() {
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

  if (!/^[a-f0-9]{40,64}$/i.test(sha)) {
    throw new Error('Offline QA could not resolve a valid repository HEAD SHA.');
  }

  return sha;
}

function resolveSourceCommit(checkedOutSha) {
  const candidate = process.env.JACKHAMMER_QA_SOURCE_COMMIT_SHA || checkedOutSha;
  if (!/^[a-f0-9]{40,64}$/i.test(candidate)) {
    return { sha: null, valid: false, errorCode: 'INVALID_SOURCE_SHA' };
  }

  try {
    execFileSync('git', ['cat-file', '-e', `${candidate}^{commit}`], {
      cwd: ROOT_DIR,
      stdio: 'ignore',
    });
    execFileSync('git', ['merge-base', '--is-ancestor', candidate, checkedOutSha], {
      cwd: ROOT_DIR,
      stdio: 'ignore',
    });
    return { sha: candidate, valid: true, errorCode: null };
  } catch (error) {
    return {
      sha: candidate,
      valid: false,
      errorCode: error instanceof Error && typeof error.code === 'string' ? error.code : 'SOURCE_COMMIT_NOT_VERIFIED',
    };
  }
}

function isWorktreeClean() {
  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return status.trim().length === 0;
}

function readTestTotals(tapOutput) {
  const readCount = (label) => {
    const match = tapOutput.match(new RegExp(`^# ${label} (\\d+)$`, 'm'));
    return match ? Number(match[1]) : null;
  };

  const tests = readCount('tests');
  const passed = readCount('pass');
  const failed = readCount('fail');
  const cancelled = readCount('cancelled');
  const skipped = readCount('skipped');

  if ([tests, passed, failed, cancelled, skipped].some((count) => count === null)) {
    return { tests: 0, passed: 0, failed: 1, cancelled: 0, skipped: 0 };
  }

  return { tests, passed, failed, cancelled, skipped };
}

function readFailedAssertionIds(tapOutput) {
  return [...tapOutput.matchAll(/^not ok \d+ - (.+)$/gm)]
    .map((match) => `test:${match[1].trim()}`);
}

function readNetworkMarkers(output) {
  const attempts = new Set();
  const operations = new Set();
  const probes = new Set();
  const localTransportConnections = new Set();
  const expectedOperations = new Map();
  const actualOperations = new Map();
  const blockedSocketShapes = new Map();
  const scenarioOutcomes = {};

  for (const match of output.matchAll(/OFFLINE_QA_NETWORK_ATTEMPT:([a-z0-9.]+):(\d+):(\d+)/gi)) {
    attempts.add(`${match[2]}:${match[3]}`);
    const operation = match[1].toLowerCase();
    operations.add(operation);
    actualOperations.set(operation, (actualOperations.get(operation) ?? 0) + 1);
  }
  for (const match of output.matchAll(/OFFLINE_QA_EXPECTED_NETWORK_ATTEMPT:([a-z0-9.]+):(\d+):(\d+)/gi)) {
    const operation = match[1].toLowerCase();
    expectedOperations.set(operation, (expectedOperations.get(operation) ?? 0) + 1);
  }
  for (const match of output.matchAll(/OFFLINE_QA_GUARD_PROBE:(\d+):(\d+)/g)) {
    probes.add(`${match[1]}:${match[2]}`);
  }
  for (const match of output.matchAll(/OFFLINE_QA_LOCAL_TRANSPORT:([a-z0-9.]+):(\d+):(\d+)/gi)) {
    localTransportConnections.add(`${match[2]}:${match[3]}`);
  }
  for (const match of output.matchAll(/OFFLINE_QA_BLOCKED_SOCKET_SHAPE:([^:\r\n]+):(\d+):(\d+)/g)) {
    blockedSocketShapes.set(match[1], (blockedSocketShapes.get(match[1]) ?? 0) + 1);
  }
  for (const match of output.matchAll(/OFFLINE_QA_SCENARIO_RESULT:([a-z0-9-]+):(passed|failed|skipped)/gi)) {
    scenarioOutcomes[match[1]] = match[2].toLowerCase();
  }

  const expectedBlockedAttempts = [...expectedOperations.values()].reduce((total, count) => total + count, 0);
  const expectedBlocksObserved = [...expectedOperations.entries()]
    .reduce((total, [operation, count]) => total + Math.min(count, actualOperations.get(operation) ?? 0), 0);
  const unexpectedAttemptsObserved = [...actualOperations.entries()]
    .reduce((total, [operation, count]) => total + Math.max(0, count - (expectedOperations.get(operation) ?? 0)), 0);

  return {
    attemptsObserved: attempts.size,
    operations: [...operations].sort(),
    expectedBlockedAttempts,
    expectedBlockedAttemptsMatched: expectedBlocksObserved === expectedBlockedAttempts,
    unexpectedAttemptsObserved,
    scenarioOutcomes,
    guardProbesBlocked: probes.size,
    localTransportConnectionsObserved: localTransportConnections.size,
    blockedSocketShapes: [...blockedSocketShapes.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([shape, count]) => ({ shape, count })),
  };
}

function projectMetrics(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const projected = {};
  for (const field of METRIC_FIELDS) {
    const candidate = Reflect.get(value, field);
    if (!Number.isInteger(candidate) || candidate < 0) {
      return null;
    }
    projected[field] = candidate;
  }

  if (projected.fixtureVersion !== FIXTURE_VERSION) {
    return null;
  }

  for (const field of ['noWritePortsExposed', 'providerHumanDecisionPending']) {
    const candidate = Reflect.get(value, field);
    if (typeof candidate !== 'boolean') {
      return null;
    }
    projected[field] = candidate;
  }

  const scenarios = Reflect.get(value, 'scenarioOutcomes');
  if (!scenarios || typeof scenarios !== 'object' || Array.isArray(scenarios)) {
    return null;
  }
  projected.scenarioOutcomes = {};
  for (const id of FIXTURE_SCENARIO_IDS) {
    const outcome = Reflect.get(scenarios, id);
    if (!['passed', 'failed', 'skipped'].includes(outcome)) {
      return null;
    }
    projected.scenarioOutcomes[id] = outcome;
  }

  const errorOutcomes = Reflect.get(value, 'errorOutcomes');
  const recoveryOutcomes = Reflect.get(value, 'recoveryOutcomes');
  if (!errorOutcomes || typeof errorOutcomes !== 'object' || Array.isArray(errorOutcomes)
    || !recoveryOutcomes || typeof recoveryOutcomes !== 'object' || Array.isArray(recoveryOutcomes)) {
    return null;
  }
  projected.errorOutcomes = {
    partialFailureNormalized: Reflect.get(errorOutcomes, 'partialFailureNormalized') === true,
    timeoutNormalized: Reflect.get(errorOutcomes, 'timeoutNormalized') === true,
    adapterExceptionNormalized: Reflect.get(errorOutcomes, 'adapterExceptionNormalized') === true,
    partialHealthyProviderResultsPreserved:
      Reflect.get(errorOutcomes, 'partialHealthyProviderResultsPreserved') === true,
    healthyProviderPreservedAfterErrors:
      Reflect.get(errorOutcomes, 'healthyProviderPreservedAfterErrors') === true,
  };
  projected.recoveryOutcomes = {
    transientFailureObserved: Reflect.get(recoveryOutcomes, 'transientFailureObserved') === true,
    retryAttempts: Number.isInteger(Reflect.get(recoveryOutcomes, 'retryAttempts'))
      ? Reflect.get(recoveryOutcomes, 'retryAttempts')
      : null,
    retrySucceeded: Reflect.get(recoveryOutcomes, 'retrySucceeded') === true,
    replayDidNotRepeat: Reflect.get(recoveryOutcomes, 'replayDidNotRepeat') === true,
    completedWorkItems: Number.isInteger(Reflect.get(recoveryOutcomes, 'completedWorkItems'))
      ? Reflect.get(recoveryOutcomes, 'completedWorkItems')
      : null,
  };

  return projected;
}

main().catch((error) => {
  process.stderr.write(`Offline QA runner failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
});
