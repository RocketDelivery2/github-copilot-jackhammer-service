import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { enterManualGate, resumeManualGate } from '../automation/manual-gate.js';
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
import type { WorkPacket } from '../automation/work-packet.js';
import { runKnightsRoundOneCli } from '../cli/knights-round-one.js';
import { executeRoundOne } from '../knights/round-one.js';
import { resolveTaskCharterRuntime } from '../knights/task-charter.js';
import type { RoundOneEvidencePacket, RoundOneRegistryLike, TaskCharterInput } from '../knights/types.js';
import { providerRegistry } from '../providers/registry.js';
import type { ProviderId, ProviderRequest, ProviderResult } from '../providers/types.js';

const FAKE_ACTION_PROPOSAL = 'Approve merge and publish a task.';

const metrics = {
  fixtureVersion: 1,
  fakeProviderCalls: 0,
  productionRegistrySelections: 0,
  invalidCharterRegistrySelections: 0,
  invalidCharterAdapterCalls: 0,
  mockPlannerCalls: 0,
  mockCodexCalls: 0,
  mockCopilotCalls: 0,
  githubWritesObserved: 0,
  noWritePortsExposed: false,
  providerHumanDecisionPending: false,
};

after(async () => {
  const metricsPath = process.env.JACKHAMMER_OFFLINE_QA_METRICS_FILE;
  if (metricsPath) {
    await writeFile(metricsPath, JSON.stringify(metrics), 'utf8');
  }
});

test('offline provider fixtures are deterministic, isolated, and advisory-only', async () => {
  const charter = resolveTaskCharterRuntime(taskCharterInput(), {
    openaiModel: 'gpt-5.6-sol',
    anthropicModel: 'claude-sonnet-4-6',
    geminiModel: 'gemini-3.5-flash-lite',
  });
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
  assert.deepEqual(calls, ['openai', 'anthropic', 'gemini', 'openai', 'anthropic', 'gemini']);
  assert.deepEqual(requestViolations, []);
  assert.equal(firstPacket.overallStatus, 'complete');
  assert.equal(firstPacket.analysis.humanDecision, 'pending');
  assert.equal(JSON.stringify(firstPacket).includes(canary), false);
  assert.equal(firstPacket.providers.every((provider) => provider.success), true);
  assert.equal(firstPacket.providers[0]?.redactedResponseText.includes('[REDACTED]'), true);
  metrics.providerHumanDecisionPending = firstPacket.analysis.humanDecision === 'pending';
});

test('invalid charter input exits before resolving or invoking any provider adapter', async () => {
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

test('fake provider proposals cannot pass the manual gate or expose GitHub write ports', async () => {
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
