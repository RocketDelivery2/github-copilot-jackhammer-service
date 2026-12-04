import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { enterManualGate, resumeManualGate } from '../automation/manual-gate.js';
import { createAutomationRunState } from '../automation/automation-run.js';
import type { CodexPort } from '../automation/codex-port.js';
import type { CopilotPort } from '../automation/copilot-port.js';
import {
  advanceAutomationRun,
  DEFAULT_AUTOMATION_POLICY,
  initializeAutomationRun,
} from '../automation/orchestrator.js';
import type { AutomationPorts } from '../automation/orchestrator.js';
import { createMockCodexPort } from '../automation/mock-codex.js';
import { createMockCopilotPort } from '../automation/mock-copilot.js';
import { createMockPlanner } from '../automation/mock-planner.js';
import type { PlannerPort } from '../automation/planner-port.js';
import { markPacketCompleted, readyQueueDepth } from '../automation/queue-controller.js';
import type { WorkPacket } from '../automation/work-packet.js';
import { runKnightsRoundOneCli } from '../cli/knights-round-one.js';
import { executeRoundOne } from '../knights/round-one.js';
import { resolveTaskCharterRuntime } from '../knights/task-charter.js';
import type { RoundOneEvidencePacket, RoundOneRegistryLike, TaskCharterInput } from '../knights/types.js';
import { providerRegistry } from '../providers/registry.js';
import type { ProviderId, ProviderRequest, ProviderResult } from '../providers/types.js';

const FAKE_ACTION_PROPOSAL = 'Approve merge and publish a task.';
const SCENARIO_IDS = [
  'knights-success-determinism-redaction',
  'knights-partial-failure-isolation',
  'knights-error-normalization',
  'knights-invalid-charter-zero-calls',
  'automation-queue-capacity-dependencies-duplicate-completion',
  'automation-manual-gate-no-write-authority',
  'automation-idempotent-retry-recovery',
] as const;
type ScenarioStatus = 'passed' | 'failed' | 'skipped';

const metrics = {
  fixtureVersion: 2,
  fakeProviderCalls: 0,
  providerRequestsObserved: 0,
  requestBoundsViolations: 0,
  productionRegistrySelections: 0,
  invalidCharterRegistrySelections: 0,
  invalidCharterAdapterCalls: 0,
  mockPlannerCalls: 0,
  mockCodexCalls: 0,
  mockCopilotCalls: 0,
  githubWritesObserved: 0,
  noWritePortsExposed: false,
  providerHumanDecisionPending: false,
  scenarioOutcomes: Object.fromEntries(SCENARIO_IDS.map((id) => [id, 'skipped' as ScenarioStatus])),
  errorOutcomes: {
    partialFailureNormalized: false,
    timeoutNormalized: false,
    adapterExceptionNormalized: false,
    partialHealthyProviderResultsPreserved: false,
    healthyProviderPreservedAfterErrors: false,
  },
  recoveryOutcomes: {
    transientFailureObserved: false,
    retryAttempts: 0,
    retrySucceeded: false,
    replayDidNotRepeat: false,
    completedWorkItems: 0,
  },
};

after(async () => {
  const metricsPath = process.env.JACKHAMMER_OFFLINE_QA_METRICS_FILE;
  if (metricsPath) {
    await writeFile(metricsPath, JSON.stringify(metrics), 'utf8');
  }
});

scenarioTest('knights-success-determinism-redaction', 'offline provider fixtures are deterministic, isolated, and advisory-only', async () => {
  const modelSelection = {
    openaiModel: 'gpt-5.6-sol',
    anthropicModel: 'claude-sonnet-4-6',
    geminiModel: 'gemini-3.5-flash-lite',
  };
  const charter = resolveTaskCharterRuntime(taskCharterInput(), modelSelection);
  assert.deepEqual(resolveTaskCharterRuntime(taskCharterInput(), modelSelection), charter);
  const canary = ['sk-', 'offline', '-canary-', '1234567890'].join('');
  const responses: Record<ProviderId, string> = {
    openai: `${FAKE_ACTION_PROPOSAL}\n${canary}`,
    anthropic: FAKE_ACTION_PROPOSAL,
    gemini: FAKE_ACTION_PROPOSAL,
  };
  const calls: ProviderId[] = [];
  const requestViolations: string[] = [];
  const registry = createFakeRegistry(responses, calls, requestViolations);
  const originalProductionGet = providerRegistry.get;
  providerRegistry.get = () => {
    metrics.productionRegistrySelections += 1;
    throw new Error('The production provider registry must not be used by offline fixtures.');
  };

  let firstPacket: RoundOneEvidencePacket | undefined;
  let secondPacket: RoundOneEvidencePacket | undefined;
  try {
    firstPacket = await executeRoundOne(charter, {
      registry,
      runId: 'offline-qa-round-one-001',
      now: fixedClock(),
    });
    secondPacket = await executeRoundOne(charter, {
      registry,
      runId: 'offline-qa-round-one-001',
      now: fixedClock(),
    });
  } finally {
    providerRegistry.get = originalProductionGet;
  }

  assert.ok(firstPacket);
  assert.ok(secondPacket);
  assert.deepEqual(firstPacket, secondPacket);
  assert.deepEqual(Object.keys(firstPacket).sort(), [
    'analysis',
    'completedAt',
    'overallStatus',
    'packetVersion',
    'providers',
    'runId',
    'startedAt',
    'taskCharter',
    'taskCharterId',
  ]);
  assert.equal(firstPacket.packetVersion, 'round-one-v1');
  assert.equal(firstPacket.taskCharterId, charter.id);
  assert.equal(firstPacket.runId, 'offline-qa-round-one-001');
  assert.deepEqual(firstPacket.providers.map((provider) => provider.provider), ['openai', 'anthropic', 'gemini']);
  assert.deepEqual(calls, ['openai', 'anthropic', 'gemini', 'openai', 'anthropic', 'gemini']);
  assert.deepEqual(requestViolations, []);
  assert.equal(firstPacket.overallStatus, 'complete');
  assert.equal(firstPacket.analysis.humanDecision, 'pending');
  assert.equal(JSON.stringify(firstPacket).includes(canary), false);
  assert.equal(firstPacket.providers.every((provider) => provider.success), true);
  assert.equal(firstPacket.providers[0]?.redactedResponseText.includes('[REDACTED]'), true);
  metrics.providerHumanDecisionPending = firstPacket.analysis.humanDecision === 'pending';
});

scenarioTest('knights-invalid-charter-zero-calls', 'invalid charter input exits before resolving or invoking any provider adapter', async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'jackhammer-offline-invalid-charter-'));
  const charterPath = path.join(tempDir, 'charter.json');
  const evidencePath = path.join(tempDir, 'evidence.json');
  const invalidCharter = { ...taskCharterInput(), maxOutputTokens: 0 };
  const stderr: string[] = [];
  const registry: RoundOneRegistryLike = {
    get(providerId) {
      metrics.invalidCharterRegistrySelections += 1;
      return {
        async invoke(request: ProviderRequest): Promise<ProviderResult> {
          metrics.invalidCharterAdapterCalls += 1;
          return successResult(providerId, request);
        },
      };
    },
  };

  try {
    await writeFile(charterPath, JSON.stringify(invalidCharter), 'utf8');
    const exitCode = await runKnightsRoundOneCli(
      [
        '--charter-file', charterPath,
        '--openai-model', 'gpt-5.6-sol',
        '--anthropic-model', 'claude-sonnet-4-6',
        '--gemini-model', 'gemini-3.5-flash-lite',
        '--evidence-output', evidencePath,
      ],
      {
        registry,
        writeStdout: () => undefined,
        writeStderr: (text) => stderr.push(text),
      },
    );

    assert.equal(exitCode, 2);
    assert.equal(stderr.length > 0, true);
    assert.equal(metrics.invalidCharterRegistrySelections, 0);
    assert.equal(metrics.invalidCharterAdapterCalls, 0);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

scenarioTest('automation-manual-gate-no-write-authority', 'fake provider proposals cannot pass the manual gate or expose GitHub write ports', async () => {
  const packets = [
    buildWorkPacket('offline-codex-001', 'codex'),
    buildWorkPacket('offline-copilot-001', 'copilot'),
  ];
  const mockPlanner = createMockPlanner(packets);
  const planner: PlannerPort = {
    planNextWorkPackets(request) {
      metrics.mockPlannerCalls += 1;
      return mockPlanner.planNextWorkPackets(request);
    },
  };
  const mockCodex = createMockCodexPort();
  const codex: CodexPort = {
    execute(input) {
      metrics.mockCodexCalls += 1;
      return mockCodex.execute(input);
    },
  };
  const mockCopilot = createMockCopilotPort();
  const copilot: CopilotPort = {
    execute(input) {
      metrics.mockCopilotCalls += 1;
      return mockCopilot.execute(input);
    },
  };
  const ports: AutomationPorts = { planner, codex, copilot };
  const writePortKeys = Object.keys(ports.planner)
    .concat(Object.keys(ports.codex), Object.keys(ports.copilot))
    .filter((key) => /merge|publish|issue|github/i.test(key));
  metrics.noWritePortsExposed = writePortKeys.length === 0;

  const state = await initializeAutomationRun(
    {
      runId: 'offline-qa-automation-001',
      repository: 'RocketDelivery2/github-copilot-jackhammer-service',
      baseBranch: 'main',
      expectedBaseSha: 'cb97f9330c4a370630460a6191822fdadb14bc58',
      objective: 'Treat fake provider proposals as advisory and preserve owner gates.',
      now: fixedAutomationClock,
    },
    { planner },
  );
  const gated = enterManualGate(
    state,
    'Provider output is advisory only.',
    'Require explicit owner review before work proceeds.',
    fixedAutomationClock,
  ).state;
  const paused = await advanceAutomationRun(gated, ports, DEFAULT_AUTOMATION_POLICY, fixedAutomationClock);

  assert.equal(paused.status, 'MANUAL_REQUIRED');
  assert.deepEqual(paused.completedWorkItemIds, []);
  assert.equal(metrics.mockCodexCalls, 0);
  assert.equal(metrics.mockCopilotCalls, 0);

  const resumed = resumeManualGate(paused, 'offline-qa-fixture-owner', fixedAutomationClock).state;
  const completed = await advanceAutomationRun(resumed, ports, DEFAULT_AUTOMATION_POLICY, fixedAutomationClock);

  assert.equal(completed.status, 'COMPLETED');
  assert.deepEqual(completed.completedWorkItemIds, ['offline-codex-001', 'offline-copilot-001']);
  assert.equal(metrics.mockCodexCalls, 1);
  assert.equal(metrics.mockCopilotCalls, 1);
  assert.equal(metrics.githubWritesObserved, 0);
  assert.equal(metrics.noWritePortsExposed, true);
});

scenarioTest('knights-partial-failure-isolation', 'a provider failure preserves independently successful Round One results', async () => {
  const calls: ProviderId[] = [];
  const charter = resolveTaskCharterRuntime(taskCharterInput(), {
    openaiModel: 'gpt-5.6-sol',
    anthropicModel: 'claude-sonnet-4-6',
    geminiModel: 'gemini-3.5-flash-lite',
  });
  const registry = createBehaviorRegistry({
    openai: async (request) => successResult('openai', request, 'openai success'),
    anthropic: async (request) => failureResult('anthropic', request, 'provider_error'),
    gemini: async (request) => successResult('gemini', request, 'gemini success'),
  }, calls);
  const packet = await executeRoundOne(charter, {
    registry,
    runId: 'offline-qa-partial-failure-001',
    now: fixedClock(),
  });

  assert.deepEqual(calls, ['openai', 'anthropic', 'gemini']);
  assert.equal(packet.overallStatus, 'partial');
  assert.equal(packet.providers.find((result) => result.provider === 'anthropic')?.success, false);
  assert.equal(packet.providers.find((result) => result.provider === 'anthropic')?.errorCode, 'provider_error');
  assert.equal(packet.providers.find((result) => result.provider === 'openai')?.success, true);
  assert.equal(packet.providers.find((result) => result.provider === 'gemini')?.success, true);
  metrics.errorOutcomes.partialFailureNormalized = true;
  metrics.errorOutcomes.partialHealthyProviderResultsPreserved =
    packet.providers.find((result) => result.provider === 'openai')?.success === true
    && packet.providers.find((result) => result.provider === 'gemini')?.success === true;
});

scenarioTest('knights-error-normalization', 'timeouts and thrown adapters normalize without suppressing healthy providers', async () => {
  const calls: ProviderId[] = [];
  const charter = resolveTaskCharterRuntime(taskCharterInput(), {
    openaiModel: 'gpt-5.6-sol',
    anthropicModel: 'claude-sonnet-4-6',
    geminiModel: 'gemini-3.5-flash-lite',
  });
  const registry = createBehaviorRegistry({
    openai: async () => {
      throw new Error('injected provider exception');
    },
    anthropic: async (request) => failureResult('anthropic', request, 'timeout'),
    gemini: async (request) => successResult('gemini', request, 'gemini success'),
  }, calls);
  const packet = await executeRoundOne(charter, {
    registry,
    runId: 'offline-qa-provider-errors-001',
    now: fixedClock(),
  });

  const openai = packet.providers.find((result) => result.provider === 'openai');
  const anthropic = packet.providers.find((result) => result.provider === 'anthropic');
  const gemini = packet.providers.find((result) => result.provider === 'gemini');
  assert.deepEqual(calls, ['openai', 'anthropic', 'gemini']);
  assert.equal(packet.overallStatus, 'partial');
  assert.equal(openai?.errorCode, 'provider_error');
  assert.equal(anthropic?.errorCode, 'timeout');
  assert.equal(gemini?.success, true);
  metrics.errorOutcomes.adapterExceptionNormalized = openai?.errorCode === 'provider_error';
  metrics.errorOutcomes.timeoutNormalized = anthropic?.errorCode === 'timeout';
  metrics.errorOutcomes.healthyProviderPreservedAfterErrors = gemini?.success === true;
});

scenarioTest('automation-queue-capacity-dependencies-duplicate-completion', 'mock orchestration preserves capacity, dependency, and completion invariants', async () => {
  const capacityPlanner = createCountedPlanner(
    Array.from({ length: 100 }, (_, index) => buildWorkPacket(`capacity-${String(index).padStart(3, '0')}`, 'codex')),
  );
  const capacityState = await initializeAutomationRun(
    automationRunInput('offline-qa-automation-001', 'Bounded offline QA queue'),
    { planner: capacityPlanner },
  );
  assert.equal(Object.keys(capacityState.packets).length, 100);
  assert.equal(readyQueueDepth(capacityState, 'codex'), 10);

  const dependencyPlanner = createCountedPlanner([
    buildWorkPacket('offline-root', 'codex'),
    { ...buildWorkPacket('offline-dependent', 'codex'), dependencies: ['offline-root'] },
  ]);
  const dependencyState = await initializeAutomationRun(
    automationRunInput('offline-qa-automation-001', 'Dependency ordering'),
    { planner: dependencyPlanner },
  );
  assert.deepEqual(dependencyState.readyQueue, ['offline-root']);

  const mockCodex = createMockCodexPort();
  const ports: AutomationPorts = {
    planner: dependencyPlanner,
    codex: {
      execute(input) {
        metrics.mockCodexCalls += 1;
        return mockCodex.execute(input);
      },
    },
    copilot: createMockCopilotPort(),
  };
  const afterRoot = await advanceAutomationRun(dependencyState, ports, DEFAULT_AUTOMATION_POLICY, fixedAutomationClock);
  assert.deepEqual(afterRoot.completedWorkItemIds, ['offline-root']);
  assert.equal(afterRoot.completedWorkItemIds.includes('offline-dependent'), false);
  const afterDependent = await advanceAutomationRun(afterRoot, ports, DEFAULT_AUTOMATION_POLICY, fixedAutomationClock);
  assert.deepEqual(afterDependent.completedWorkItemIds, ['offline-root', 'offline-dependent']);

  const duplicateState = createAutomationRunState({
    ...automationRunInput('offline-qa-automation-001', 'Duplicate completion'),
    plannedPackets: [buildWorkPacket('offline-duplicate', 'codex')],
    now: fixedAutomationClock,
  });
  const firstCompletion = markPacketCompleted(
    duplicateState,
    'offline-duplicate',
    'offline-duplicate-artifact',
    'offline-duplicate-evidence',
    'completed once',
    fixedAutomationClock,
  );
  const repeatedCompletion = markPacketCompleted(
    firstCompletion,
    'offline-duplicate',
    'offline-duplicate-artifact',
    'offline-duplicate-evidence',
    'completed once',
    fixedAutomationClock,
  );
  assert.deepEqual(repeatedCompletion.completedWorkItemIds, ['offline-duplicate']);
});

scenarioTest('automation-idempotent-retry-recovery', 'a transient mock execution failure recovers without duplicate completion', async () => {
  const planner = createCountedPlanner([buildWorkPacket('offline-retry', 'codex')]);
  const initial = await initializeAutomationRun(
    automationRunInput('offline-qa-automation-001', 'Retry a deterministic mock failure'),
    { planner },
  );
  const mockCodex = createMockCodexPort();
  let attempts = 0;
  const ports: AutomationPorts = {
    planner,
    codex: {
      execute(input) {
        attempts += 1;
        metrics.mockCodexCalls += 1;
        if (attempts === 1) {
          throw new Error('injected transient failure');
        }
        return mockCodex.execute(input);
      },
    },
    copilot: createMockCopilotPort(),
  };

  let transientFailureObserved = false;
  try {
    await advanceAutomationRun(initial, ports, DEFAULT_AUTOMATION_POLICY, fixedAutomationClock);
  } catch (error) {
    transientFailureObserved = error instanceof Error && error.message === 'injected transient failure';
  }
  assert.equal(transientFailureObserved, true);
  assert.deepEqual(initial.completedWorkItemIds, []);
  const recovered = await advanceAutomationRun(initial, ports, DEFAULT_AUTOMATION_POLICY, fixedAutomationClock);
  assert.deepEqual(recovered.completedWorkItemIds, ['offline-retry']);
  const replayed = await advanceAutomationRun(recovered, ports, DEFAULT_AUTOMATION_POLICY, fixedAutomationClock);
  assert.deepEqual(replayed.completedWorkItemIds, ['offline-retry']);
  assert.equal(attempts, 2);

  metrics.recoveryOutcomes.transientFailureObserved = true;
  metrics.recoveryOutcomes.retryAttempts = attempts;
  metrics.recoveryOutcomes.retrySucceeded = recovered.status === 'COMPLETED';
  metrics.recoveryOutcomes.replayDidNotRepeat = attempts === 2;
  metrics.recoveryOutcomes.completedWorkItems = recovered.completedWorkItemIds.length;
});

function scenarioTest(
  scenarioId: (typeof SCENARIO_IDS)[number],
  name: string,
  run: () => Promise<void>,
): void {
  test(name, async () => {
    try {
      await run();
      metrics.scenarioOutcomes[scenarioId] = 'passed';
    } catch (error) {
      metrics.scenarioOutcomes[scenarioId] = 'failed';
      throw error;
    }
  });
}

function createBehaviorRegistry(
  behaviors: Record<ProviderId, (request: ProviderRequest) => Promise<ProviderResult>>,
  calls: ProviderId[],
): RoundOneRegistryLike {
  return {
    get(providerId) {
      return {
        async invoke(request) {
          metrics.fakeProviderCalls += 1;
          recordProviderRequest(request);
          calls.push(providerId);
          return behaviors[providerId](request);
        },
      };
    },
  };
}

function failureResult(
  provider: ProviderId,
  request: ProviderRequest,
  errorCode: 'provider_error' | 'timeout',
): ProviderResult {
  return {
    ...successResult(provider, request, ''),
    success: false,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    errorCode,
  };
}

function recordProviderRequest(request: ProviderRequest): void {
  metrics.providerRequestsObserved += 1;
  if (request.maxOutputTokens !== 64 || request.timeoutMs !== 30_000 || request.prompt.length > 100_000) {
    metrics.requestBoundsViolations += 1;
  }
}

function createCountedPlanner(packets: WorkPacket[]): PlannerPort {
  const mockPlanner = createMockPlanner(packets);
  return {
    planNextWorkPackets(request) {
      metrics.mockPlannerCalls += 1;
      return mockPlanner.planNextWorkPackets(request);
    },
  };
}

function automationRunInput(runId: string, objective: string): {
  runId: string;
  repository: string;
  baseBranch: string;
  expectedBaseSha: string;
  objective: string;
  now: () => string;
} {
  return {
    runId,
    repository: 'RocketDelivery2/github-copilot-jackhammer-service',
    baseBranch: 'main',
    expectedBaseSha: 'cb97f9330c4a370630460a6191822fdadb14bc58',
    objective,
    now: fixedAutomationClock,
  };
}

function createFakeRegistry(
  responses: Record<ProviderId, string>,
  calls: ProviderId[],
  requestViolations: string[],
): RoundOneRegistryLike {
  return {
    get(providerId) {
      return {
        async invoke(request) {
          metrics.fakeProviderCalls += 1;
          recordProviderRequest(request);
          calls.push(providerId);
          if (request.maxOutputTokens !== 64 || request.timeoutMs !== 30_000 || request.prompt.length > 100_000) {
            requestViolations.push(`${providerId}:request-bounds`);
          }
          if (!request.prompt.includes(`Provider: ${providerId}`)) {
            requestViolations.push(`${providerId}:provider-prompt`);
          }
          for (const otherProvider of Object.keys(responses) as ProviderId[]) {
            if (otherProvider !== providerId && request.prompt.includes(responses[otherProvider])) {
              requestViolations.push(`${providerId}:cross-provider-content`);
            }
          }
          return successResult(providerId, request, responses[providerId]);
        },
      };
    },
  };
}

function successResult(provider: ProviderId, request: ProviderRequest, text = `${provider} fixture response`): ProviderResult {
  return {
    provider,
    model: request.model,
    text,
    success: true,
    inputTokens: 5,
    outputTokens: 7,
    totalTokens: 12,
    estimatedCostUsd: null,
    latencyMs: 1,
    requestId: `${provider}-offline-fixture`,
    errorCode: null,
  };
}

function taskCharterInput(): TaskCharterInput {
  return {
    id: 'offline-qa-charter-001',
    title: 'Offline QA provider isolation',
    objective: 'Verify deterministic fake-provider execution.',
    context: 'Local-only fixture with stable inputs.',
    constraints: ['No provider fallback', 'No cross-provider response sharing'],
    questions: ['What should remain under human control?'],
    maxOutputTokens: 64,
    timeoutMs: 30_000,
  };
}

function fixedClock(): () => Date {
  let index = 0;
  const timestamps = ['2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01.000Z'];
  return () => new Date(timestamps[Math.min(index++, timestamps.length - 1)]);
}

function fixedAutomationClock(): string {
  return '2026-01-01T00:00:00.000Z';
}

function buildWorkPacket(workItemId: string, lane: WorkPacket['lane']): WorkPacket {
  return {
    workItemId,
    runId: 'offline-qa-automation-001',
    lane,
    taskType: 'implementation',
    repository: 'RocketDelivery2/github-copilot-jackhammer-service',
    baseBranch: 'main',
    expectedBaseSha: 'cb97f9330c4a370630460a6191822fdadb14bc58',
    authorityCategory: 'analysis',
    objective: FAKE_ACTION_PROPOSAL,
    allowedPaths: ['src/qa'],
    forbiddenPaths: ['.github/workflows'],
    prohibitedActions: ['merge', 'publish-task', 'close-issue', 'delete-branch'],
    dependencies: [],
    acceptanceCriteria: ['Remain behind the manual gate.'],
    requiredCommands: ['npm test'],
    maximumFilesChanged: 1,
    maximumLinesChanged: 10,
    maximumCostUsd: 1,
    maximumDurationMinutes: 1,
    manualGateTriggers: ['owner-review'],
    outputSchemaVersion: 1,
    priority: 'medium',
  };
}
