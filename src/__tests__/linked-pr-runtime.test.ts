import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  handleLinkedPR,
  type LinkedPRRuntimeDependencies,
} from '../linked-pr-runtime.js';
import { buildPullRequestAutomationPolicy } from '../runtime-policy.js';
import type { ActiveWorkItem, CommandQueueItem, QueueState } from '../types.js';

describe('linked PR runtime', () => {
  it('keeps active work and performs no mutations in dry run with every automation flag enabled', async () => {
    const config = {
      DRY_RUN: true,
      FULL_AUTOPILOT: true,
      AUTO_APPROVE_PR: true,
      AUTO_MERGE_PR: true,
      AUTO_CLOSE_ISSUE: true,
      AUTO_DELETE_BRANCH: true,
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
      mergePR: 0,
      closeIssue: 0,
      deleteBranch: 0,
      completeActiveWork: 0,
      continuationProvider: 0,
    };
    const recordedOutcomes: string[] = [];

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
      }),
      getPRComments: async () => [],
      getPRReviews: async () => [],
      getPRChecks: async () => [{ name: 'test-and-build', status: 'completed', conclusion: 'success' }],
      allChecksPassed: checks => checks.length > 0
        && checks.every(check => check.status === 'completed' && check.conclusion === 'success'),
      anyCheckFailed: checks => checks.some(
        check => check.status === 'completed'
          && (check.conclusion === 'failure' || check.conclusion === 'error'),
      ),
      createContinuationComment: async () => {
        calls.continuationProvider++;
        return 'unexpected continuation';
      },
      postComment: async () => {},
      approvePR: async () => {
        calls.approvePR++;
      },
      mergePR: async () => {
        calls.mergePR++;
      },
      completeActiveWork: async () => {
        calls.completeActiveWork++;
        calls.closeIssue++;
        calls.deleteBranch++;
        recordedOutcomes.push('merged');
      },
      recordResult: (_state, _active, outcome) => {
        recordedOutcomes.push(outcome);
      },
    };

    const stillActive = await handleLinkedPR(state, active, dependencies);

    assert.equal(stillActive, true);
    assert.deepEqual(calls, {
      approvePR: 0,
      mergePR: 0,
      closeIssue: 0,
      deleteBranch: 0,
      completeActiveWork: 0,
      continuationProvider: 0,
    });
    assert.deepEqual(recordedOutcomes, []);
    assert.deepEqual(state.recentCopilotResults, []);
    assert.equal(state.activeWorkItem, active);
    assert.deepEqual(state.commandQueue, [queueItem]);
  });
});
