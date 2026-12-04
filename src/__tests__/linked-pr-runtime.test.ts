import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  completeActiveWork,
  handleLinkedPR,
  type ActiveWorkCompletionDependencies,
  type LinkedPRRuntimeDependencies,
} from '../linked-pr-runtime.js';
import { buildPullRequestAutomationPolicy } from '../runtime-policy.js';
import type { ActiveWorkItem, CommandQueueItem, QueueState } from '../types.js';

describe('linked PR runtime', () => {
  it('keeps active work and performs no mutations in dry run with every automation flag enabled', async () => {
    const harness = createRuntimeHarness({ dryRun: true, automationFlagsEnabled: true });

    const stillActive = await handleLinkedPR(harness.state, harness.active, harness.dependencies);

    assert.equal(stillActive, true);
    assert.equal(harness.calls.approvePR, 0);
    assert.equal(harness.calls.mergePR, 0);
    assert.equal(harness.calls.closeIssue, 0);
    assert.equal(harness.calls.deleteBranch, 0);
    assert.equal(harness.calls.completeActiveWork, 0);
    assert.equal(harness.calls.continuationProvider, 0);
    assert.deepEqual(harness.results, []);
    assert.deepEqual(harness.state.recentCopilotResults, []);
    assert.equal(harness.state.activeWorkItem, harness.active);
    assert.deepEqual(harness.state.commandQueue, [harness.queueItem]);
  });
});

describe('linked PR runtime lifecycle branches', () => {
  it('reconciles an already-merged PR without closing the issue or deleting the branch in dry run', async () => {
    const harness = createRuntimeHarness({
      dryRun: true,
      automationFlagsEnabled: true,
      pr: { state: 'closed', merged: true },
    });

    const stillActive = await handleLinkedPR(harness.state, harness.active, harness.dependencies);

    assert.equal(stillActive, false);
    assert.equal(harness.calls.completeActiveWork, 1);
    assert.equal(harness.calls.closeIssue, 0);
    assert.equal(harness.calls.deleteBranch, 0);
    assert.equal(harness.calls.approvePR, 0);
    assert.equal(harness.calls.mergePR, 0);
    assert.deepEqual(harness.results.map(result => result.outcome), ['merged']);
    assert.equal(harness.results[0]?.summary, 'PR #314 merged successfully.');
    assert.equal(harness.state.activeWorkItem, undefined);
    assert.deepEqual(harness.state.commandQueue, [harness.queueItem]);
  });

  it('clears a closed unmerged PR as an error without completing or mutating work', async () => {
    const harness = createRuntimeHarness({
      automationFlagsEnabled: true,
      pr: { state: 'closed', merged: false },
    });

    const stillActive = await handleLinkedPR(harness.state, harness.active, harness.dependencies);

    assert.equal(stillActive, false);
    assert.equal(harness.calls.completeActiveWork, 0);
    assert.equal(harness.calls.approvePR, 0);
    assert.equal(harness.calls.mergePR, 0);
    assert.deepEqual(harness.results.map(result => result.outcome), ['error']);
    assert.equal(harness.state.activeWorkItem, undefined);
    assert.deepEqual(harness.state.commandQueue, [harness.queueItem]);
  });

  it('continues a PR question through the injected provider and keeps active work', async () => {
    const harness = createRuntimeHarness({
      comments: ['Could you clarify the requirements?'],
      automationFlagsEnabled: true,
    });

    const stillActive = await handleLinkedPR(harness.state, harness.active, harness.dependencies);

    assert.equal(stillActive, true);
    assert.equal(harness.calls.continuationProvider, 1);
    assert.equal(harness.calls.postComment, 1);
    assert.deepEqual(harness.calls.commentBodies, ['Generated continuation.']);
    assert.deepEqual(harness.results.map(result => result.outcome), ['question']);
    assert.equal(harness.calls.approvePR, 0);
    assert.equal(harness.calls.mergePR, 0);
    assert.equal(harness.calls.completeActiveWork, 0);
    assert.equal(harness.state.activeWorkItem, harness.active);
    assert.deepEqual(harness.state.commandQueue, [harness.queueItem]);
  });

  it('propagates continuation-provider errors without posting, recording, or clearing active work', async () => {
    const harness = createRuntimeHarness({
      comments: ['Could you clarify the requirements?'],
      automationFlagsEnabled: true,
    });
    const providerError = new Error('injected continuation provider failure');
    harness.dependencies.createContinuationComment = async () => {
      harness.calls.continuationProvider++;
      throw providerError;
    };

    await assert.rejects(
      handleLinkedPR(harness.state, harness.active, harness.dependencies),
      error => error === providerError,
    );

    assert.equal(harness.calls.continuationProvider, 1);
    assert.equal(harness.calls.postComment, 0);
    assert.deepEqual(harness.results, []);
    assert.equal(harness.calls.completeActiveWork, 0);
    assert.equal(harness.state.activeWorkItem, harness.active);
    assert.deepEqual(harness.state.commandQueue, [harness.queueItem]);
  });

  it('preserves active work while checks are pending or failed', async () => {
    const pending = createRuntimeHarness({
      checks: [{ name: 'test-and-build', status: 'in_progress', conclusion: null }],
      automationFlagsEnabled: true,
    });

    assert.equal(await handleLinkedPR(pending.state, pending.active, pending.dependencies), true);
    assert.equal(pending.calls.completeActiveWork, 0);
    assert.deepEqual(pending.results, []);
    assert.equal(pending.state.activeWorkItem, pending.active);
    assert.deepEqual(pending.state.commandQueue, [pending.queueItem]);

    const failed = createRuntimeHarness({
      checks: [{ name: 'test-and-build', status: 'completed', conclusion: 'failure' }],
      automationFlagsEnabled: true,
    });

    assert.equal(await handleLinkedPR(failed.state, failed.active, failed.dependencies), true);
    assert.equal(failed.calls.postComment, 1);
    assert.match(failed.calls.commentBodies[0] ?? '', /test-and-build/);
    assert.equal(failed.calls.completeActiveWork, 0);
    assert.deepEqual(failed.results.map(result => result.outcome), ['error']);
    assert.equal(failed.state.activeWorkItem, failed.active);
    assert.deepEqual(failed.state.commandQueue, [failed.queueItem]);
  });

  it('approves and merges passing checks through injected ports when automation is enabled', async () => {
    const harness = createRuntimeHarness({ automationFlagsEnabled: true });

    const stillActive = await handleLinkedPR(harness.state, harness.active, harness.dependencies);

    assert.equal(stillActive, false);
    assert.equal(harness.calls.approvePR, 1);
    assert.equal(harness.calls.mergePR, 1);
    assert.equal(harness.calls.completeActiveWork, 1);
    assert.equal(harness.calls.closeIssue, 1);
    assert.equal(harness.calls.deleteBranch, 1);
    assert.deepEqual(harness.results.map(result => result.outcome), ['merged']);
    assert.equal(harness.state.activeWorkItem, undefined);
    assert.deepEqual(harness.state.commandQueue, [harness.queueItem]);
  });

  it('retains the dry-run completion guards even if completion policy flags are enabled', async () => {
    const harness = createRuntimeHarness({ dryRun: true });
    const dependencies: ActiveWorkCompletionDependencies = {
      config: { DRY_RUN: true },
      automation: { closeIssueAfterMerge: true, deleteBranchAfterMerge: true },
      closeIssue: async () => {
        harness.calls.closeIssue++;
      },
      deleteBranch: async () => {
        harness.calls.deleteBranch++;
      },
      recordResult: harness.dependencies.recordResult,
    };

    await completeActiveWork(harness.state, harness.active, 314, 'copilot/continue-queued-work', dependencies);

    assert.equal(harness.calls.closeIssue, 0);
    assert.equal(harness.calls.deleteBranch, 0);
    assert.deepEqual(harness.results.map(result => result.outcome), ['merged']);
    assert.equal(harness.state.activeWorkItem, undefined);
  });
});

type RuntimeHarnessOptions = {
  dryRun?: boolean;
  automationFlagsEnabled?: boolean;
  pr?: Partial<Awaited<ReturnType<LinkedPRRuntimeDependencies['getPR']>>>;
  comments?: string[];
  reviews?: Awaited<ReturnType<LinkedPRRuntimeDependencies['getPRReviews']>>;
  checks?: Awaited<ReturnType<LinkedPRRuntimeDependencies['getPRChecks']>>;
};

function createRuntimeHarness(options: RuntimeHarnessOptions = {}) {
  const flagsEnabled = options.automationFlagsEnabled ?? false;
  const config = {
    DRY_RUN: options.dryRun ?? false,
    FULL_AUTOPILOT: flagsEnabled,
    AUTO_APPROVE_PR: flagsEnabled,
    AUTO_MERGE_PR: flagsEnabled,
    AUTO_CLOSE_ISSUE: flagsEnabled,
    AUTO_DELETE_BRANCH: flagsEnabled,
    MERGE_METHOD: 'squash' as const,
    COPILOT_ASSIGNEE: 'copilot',
  };
  const automation = buildPullRequestAutomationPolicy(config);
  const active: ActiveWorkItem = {
    issueNumber: 42,
    issueUrl: 'https://github.com/RocketDelivery2/github-copilot-jackhammer-service/issues/42',
    title: 'Continue the queued work',
    linkedPRNumber: 314,
    linkedPRUrl: 'https://github.com/RocketDelivery2/github-copilot-jackhammer-service/pull/314',
    startedAt: '2026-01-01T00:00:00.000Z',
  };
  const queueItem: CommandQueueItem = {
    hash: 'queued-work-hash',
    title: 'Next queued work',
    priority: 'medium',
    issueNumber: 43,
    issueUrl: 'https://github.com/RocketDelivery2/github-copilot-jackhammer-service/issues/43',
    prompt: 'Keep this queued.',
  };
  const state: QueueState = {
    createdIssueHashes: {},
    activeWorkItem: active,
    commandQueue: [queueItem],
    recentCopilotResults: [],
  };
  const calls = {
    approvePR: 0,
    closeIssue: 0,
    completeActiveWork: 0,
    continuationProvider: 0,
    deleteBranch: 0,
    mergePR: 0,
    postComment: 0,
    commentBodies: [] as string[],
  };
  const results: Array<{ outcome: string; summary: string }> = [];
  const recordResult: LinkedPRRuntimeDependencies['recordResult'] = (_state, _active, outcome, summary) => {
    results.push({ outcome, summary });
  };
  const dependencies: LinkedPRRuntimeDependencies = {
    config: { DRY_RUN: config.DRY_RUN, COPILOT_ASSIGNEE: config.COPILOT_ASSIGNEE },
    automation,
    getPR: async () => ({
      number: 314,
      title: 'Continue the queued work',
      body: '',
      state: 'open',
      url: active.linkedPRUrl!,
      headRef: 'copilot/continue-queued-work',
      merged: false,
      mergeable: true,
      ...options.pr,
    }),
    getPRComments: async () => options.comments ?? [],
    getPRReviews: async () => options.reviews ?? [],
    getPRChecks: async () => options.checks ?? [
      { name: 'test-and-build', status: 'completed', conclusion: 'success' },
    ],
    allChecksPassed: checks => checks.length > 0
      && checks.every(check => check.status === 'completed' && check.conclusion === 'success'),
    anyCheckFailed: checks => checks.some(
      check => check.status === 'completed'
        && (check.conclusion === 'failure' || check.conclusion === 'error'),
    ),
    createContinuationComment: async () => {
      calls.continuationProvider++;
      return 'Generated continuation.';
    },
    postComment: async (_prNumber, body) => {
      calls.postComment++;
      calls.commentBodies.push(body);
    },
    approvePR: async () => {
      calls.approvePR++;
    },
    mergePR: async () => {
      calls.mergePR++;
    },
    completeActiveWork: async (completionState, completionActive, prNumber, headRef) => {
      calls.completeActiveWork++;
      await completeActiveWork(completionState, completionActive, prNumber, headRef, {
        config: { DRY_RUN: config.DRY_RUN },
        automation,
        closeIssue: async () => {
          calls.closeIssue++;
        },
        deleteBranch: async () => {
          calls.deleteBranch++;
        },
        recordResult,
      });
    },
    recordResult,
  };

  return { active, calls, dependencies, queueItem, results, state };
}
