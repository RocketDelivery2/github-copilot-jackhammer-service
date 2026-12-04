import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  completeActiveWork,
  handleLinkedPR,
  isConfirmedMerge,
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

  it('does not complete work when the merge port resolves merged=false', async () => {
    const harness = createRuntimeHarness({
      automationFlagsEnabled: true,
      mergeResult: { merged: false, sha: null },
    });

    const stillActive = await handleLinkedPR(harness.state, harness.active, harness.dependencies);

    assert.equal(stillActive, true);
    assert.equal(harness.calls.mergePR, 1);
    assert.equal(harness.calls.completeActiveWork, 0);
    assert.equal(harness.calls.closeIssue, 0);
    assert.equal(harness.calls.deleteBranch, 0);
    assert.deepEqual(harness.results.map(result => result.outcome), ['error']);
    assert.match(harness.results[0]?.summary ?? '', /not confirmed/);
    assert.equal(harness.state.activeWorkItem, harness.active);
    assert.deepEqual(harness.state.commandQueue, [harness.queueItem]);
  });

  it('fails closed on ambiguous merge results', async () => {
    const ambiguous: unknown[] = [
      undefined,
      null,
      {},
      { merged: 'true' },
      { merged: 1 },
      { merged: null },
      'merged',
      true,
    ];
    for (const mergeResult of ambiguous) {
      const harness = createRuntimeHarness({ automationFlagsEnabled: true, mergeResult });

      const stillActive = await handleLinkedPR(harness.state, harness.active, harness.dependencies);

      const label = JSON.stringify(mergeResult) ?? 'undefined';
      assert.equal(stillActive, true, label);
      assert.equal(harness.calls.mergePR, 1, label);
      assert.equal(harness.calls.completeActiveWork, 0, label);
      assert.equal(harness.calls.closeIssue, 0, label);
      assert.equal(harness.calls.deleteBranch, 0, label);
      assert.deepEqual(harness.results.map(result => result.outcome), ['error'], label);
      assert.equal(harness.state.activeWorkItem, harness.active, label);
    }
  });

  it('propagates a thrown merge failure without success, close, or delete', async () => {
    const mergeError = new Error('injected merge failure (405 not mergeable)');
    const harness = createRuntimeHarness({ automationFlagsEnabled: true, mergeError });

    await assert.rejects(
      handleLinkedPR(harness.state, harness.active, harness.dependencies),
      error => error === mergeError,
    );

    assert.equal(harness.calls.mergePR, 1);
    assert.equal(harness.calls.completeActiveWork, 0);
    assert.equal(harness.calls.closeIssue, 0);
    assert.equal(harness.calls.deleteBranch, 0);
    assert.deepEqual(harness.results, []);
    assert.equal(harness.state.activeWorkItem, harness.active);
    assert.deepEqual(harness.state.commandQueue, [harness.queueItem]);
  });

  it('completes work only after a confirmed merge result', async () => {
    const harness = createRuntimeHarness({
      automationFlagsEnabled: true,
      mergeResult: { merged: true, sha: '0123456789abcdef0123456789abcdef01234567' },
    });

    const stillActive = await handleLinkedPR(harness.state, harness.active, harness.dependencies);

    assert.equal(stillActive, false);
    assert.deepEqual(harness.calls.mergeMethods, ['squash']);
    assert.equal(harness.calls.completeActiveWork, 1);
    assert.equal(harness.calls.closeIssue, 1);
    assert.equal(harness.calls.deleteBranch, 1);
    assert.deepEqual(harness.results.map(result => result.outcome), ['merged']);
    assert.equal(harness.state.activeWorkItem, undefined);
  });

  it('never calls the merge port in dry run even when it would confirm a merge', async () => {
    const harness = createRuntimeHarness({
      dryRun: true,
      automationFlagsEnabled: true,
      mergeResult: { merged: true, sha: '0123456789abcdef0123456789abcdef01234567' },
    });

    const stillActive = await handleLinkedPR(harness.state, harness.active, harness.dependencies);

    assert.equal(stillActive, true);
    assert.equal(harness.calls.approvePR, 0);
    assert.equal(harness.calls.mergePR, 0);
    assert.equal(harness.calls.completeActiveWork, 0);
    assert.equal(harness.calls.closeIssue, 0);
    assert.equal(harness.calls.deleteBranch, 0);
    assert.deepEqual(harness.results, []);
    assert.equal(harness.state.activeWorkItem, harness.active);
  });

  it('suppresses continuation and check-failure comments in dry run', async () => {
    const question = createRuntimeHarness({
      dryRun: true,
      automationFlagsEnabled: true,
      comments: ['Could you clarify the requirements?'],
    });
    assert.equal(await handleLinkedPR(question.state, question.active, question.dependencies), true);
    assert.equal(question.calls.continuationProvider, 0);
    assert.equal(question.calls.postComment, 0);
    assert.equal(question.calls.mergePR, 0);
    assert.equal(question.state.activeWorkItem, question.active);

    const failed = createRuntimeHarness({
      dryRun: true,
      automationFlagsEnabled: true,
      checks: [{ name: 'test-and-build', status: 'completed', conclusion: 'failure' }],
    });
    assert.equal(await handleLinkedPR(failed.state, failed.active, failed.dependencies), true);
    assert.equal(failed.calls.postComment, 0);
    assert.equal(failed.calls.mergePR, 0);
    assert.deepEqual(failed.results.map(result => result.outcome), ['error']);
    assert.equal(failed.state.activeWorkItem, failed.active);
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

describe('isConfirmedMerge', () => {
  it('accepts only an object whose merged field is exactly true', () => {
    assert.equal(isConfirmedMerge({ merged: true, sha: null }), true);
    for (const value of [undefined, null, {}, { merged: false }, { merged: 'true' }, { merged: 1 }, true, 'merged', []]) {
      assert.equal(isConfirmedMerge(value), false, JSON.stringify(value) ?? 'undefined');
    }
  });
});

type RuntimeHarnessOptions = {
  dryRun?: boolean;
  automationFlagsEnabled?: boolean;
  pr?: Partial<Awaited<ReturnType<LinkedPRRuntimeDependencies['getPR']>>>;
  comments?: string[];
  reviews?: Awaited<ReturnType<LinkedPRRuntimeDependencies['getPRReviews']>>;
  checks?: Awaited<ReturnType<LinkedPRRuntimeDependencies['getPRChecks']>>;
  /** Value the fake merge port resolves with; defaults to a confirmed merge. */
  mergeResult?: unknown;
  /** When set, the fake merge port rejects with this error instead. */
  mergeError?: Error;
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
    mergeMethods: [] as string[],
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
    mergePR: async (_prNumber, mergeMethod) => {
      calls.mergePR++;
      calls.mergeMethods.push(mergeMethod);
      if (options.mergeError) throw options.mergeError;
      const result = 'mergeResult' in options
        ? options.mergeResult
        : { merged: true, sha: '0123456789abcdef0123456789abcdef01234567' };
      return result as Awaited<ReturnType<LinkedPRRuntimeDependencies['mergePR']>>;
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
