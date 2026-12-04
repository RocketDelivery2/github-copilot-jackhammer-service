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

  it('matches the workflow by ignoring ref case for main and report branches', () => {
    assert.equal(shouldOpenDraftPullRequest({
      eventName: 'create',
      refType: 'branch',
      refName: 'MAIN',
    }), false);
    assert.equal(shouldOpenDraftPullRequest({
      eventName: 'create',
      refType: 'branch',
      refName: 'Main',
    }), false);
    assert.equal(shouldOpenDraftPullRequest({
      eventName: 'create',
      refType: 'branch',
      refName: 'JH-agent-report-grok',
    }), false);
    assert.equal(shouldOpenDraftPullRequest({
      eventName: 'create',
      refType: 'branch',
      refName: 'JH-Agent-Report-codex',
    }), false);
    assert.equal(shouldOpenDraftPullRequest({
      eventName: 'create',
      refType: 'branch',
      refName: 'Cursor/ordinary-work',
    }), true);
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

  it('keeps the create-event exclusion and unconditionally blocks report branches from auto-merge mutations', () => {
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

    const reportBranchGate = mergeJob.indexOf('jh-agent-report-*');
    const approvalDecision = mergeJob.indexOf('DO_APPROVE=true');
    const mergeDecision = mergeJob.indexOf('DO_ARM=true');
    assert.notEqual(reportBranchGate, -1);
    assert.ok(reportBranchGate < approvalDecision);
    assert.ok(reportBranchGate < mergeDecision);
    assert.doesNotMatch(mergeJob, /GATE_PASS\s*=\s*true/, 'report-branch denial cannot be reset later');
    assert.match(mergeJob, /case "\$\{HEAD_REF,,\}" in/);
    assert.match(mergeJob, /GATE_PASS=false[\s\S]*agent report branches are excluded from automatic approval and merge/);
  });

  it('unconditionally blocks ready report PRs with qualifying labels from safe-automerge', () => {
    const workflow = readFileSync('.github/workflows/safe-automerge.yml', 'utf8');
    const gateStep = workflow.slice(
      workflow.indexOf('      - name: Evaluate automerge safety gates'),
      workflow.indexOf('      - name: Write gate summary'),
    );
    const reportBranchGate = gateStep.indexOf('jh-agent-report-*');
    const firstEligibilityGate = gateStep.indexOf('# Gate 1: PR must be open');
    const autoMergeMutation = workflow.indexOf('gh pr merge --auto');
    const reportGateBlock = gateStep.slice(reportBranchGate, firstEligibilityGate);

    assert.match(gateStep, /PR_HEAD_REF=.*headRefName/);
    assert.ok(reportBranchGate !== -1 && reportBranchGate < firstEligibilityGate);
    assert.match(workflow, /PR_NUMBER_INPUT[\s\S]*echo "pr_number=\$PR_NUMBER_INPUT"/);
    assert.equal((gateStep.match(/GATE_PASS=true/g) ?? []).length, 1, 'report-branch denial cannot be reset later');
    assert.doesNotMatch(reportGateBlock, /isDraft|labels|workflow_dispatch/i);
    assert.match(gateStep, /case "\$\{PR_HEAD_REF,,\}" in/);
    assert.match(gateStep, /GATE_PASS=false[\s\S]*automatic approval and merge are disabled for report branches/);
    assert.ok(autoMergeMutation > workflow.indexOf('steps.gates.outputs.gate_pass == \'true\''));
    assert.match(workflow, /if: steps\.gates\.outputs\.gate_pass == 'false' && steps\.gates\.outputs\.report_branch != 'true'/);
    assert.match(gateStep, /REPORT_BRANCH=true[\s\S]*echo "report_branch=\$REPORT_BRANCH" >> \$GITHUB_OUTPUT/);
  });
});
