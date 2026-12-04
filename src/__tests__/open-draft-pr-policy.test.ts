import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { shouldOpenDraftPullRequest } from '../open-draft-pr-policy.js';

describe('draft pull request branch policy', () => {
  it('opens a draft for an ordinary branch create and skips report branches', () => {
    assert.equal(shouldOpenDraftPullRequest({
      eventName: 'create',
      refType: 'branch',
      refName: 'cursor/ordinary-work',
    }), true);
    assert.equal(shouldOpenDraftPullRequest({
      eventName: 'create',
      refType: 'branch',
      refName: 'chatgpt/jh-agent-reporting-001',
    }), true);
    assert.equal(shouldOpenDraftPullRequest({
      eventName: 'create',
      refType: 'branch',
      refName: 'jh-agent-report-grok',
    }), false);
    assert.equal(shouldOpenDraftPullRequest({
      eventName: 'create',
      refType: 'branch',
      refName: 'jh-agent-report-codex',
    }), false);
  });

  it('does not open a draft for main, tags, or pull request events', () => {
    assert.equal(shouldOpenDraftPullRequest({
      eventName: 'create',
      refType: 'branch',
      refName: 'main',
    }), false);
    assert.equal(shouldOpenDraftPullRequest({
      eventName: 'create',
      refType: 'tag',
      refName: 'cursor/ordinary-work',
    }), false);
    assert.equal(shouldOpenDraftPullRequest({
      eventName: 'pull_request',
      refType: 'branch',
      refName: 'cursor/ordinary-work',
    }), false);
  });

  it('keeps the create-event exclusion in the workflow and leaves merge gates intact', () => {
    const workflow = readFileSync('.github/workflows/auto-merge.yml', 'utf8');
    const openJob = workflow.slice(
      workflow.indexOf('  open-pr-on-branch:'),
      workflow.indexOf('  approve-and-merge:'),
    );
    const mergeJob = workflow.slice(workflow.indexOf('  approve-and-merge:'));

    assert.match(openJob, /github\.event_name == 'create'/);
    assert.match(openJob, /github\.ref_type == 'branch'/);
    assert.match(openJob, /github\.ref_name != 'main'/);
    assert.match(openJob, /!startsWith\(github\.ref_name, 'jh-agent-report-'\)/);
    assert.match(mergeJob, /if: github\.event_name == 'pull_request'/);
    assert.match(mergeJob, /security/);
    assert.match(mergeJob, /do-not-merge/);
    assert.match(mergeJob, /no-auto-merge/);
    assert.doesNotMatch(mergeJob, /jh-agent-report-/);
  });
});
