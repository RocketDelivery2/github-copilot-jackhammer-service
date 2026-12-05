import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareAgentReport, renderAgentReport, type AgentReportFields, type ReportAgent } from './report-document.js';
import { inspectAgentReportPublicationState, interpretLsRemote, publishAgentReportCore, pushOutcomeIsConfirmed } from './publish-agent-report-core.js';
import type { GitRunner } from './trusted-git.js';
import {
  PUBLISHER_CANONICAL_REMOTE,
  PUBLISHER_REPOSITORY,
  PUBLISHER_REPOSITORY_ID,
  isPublicationConfirmation,
  publicationConfirmation,
  renderPublicationPrompt,
  validateProductionDestination,
} from './publish-agent-report.js';

const SHA = 'cbd6b4cecf5fba3b9cea2d469ea985223e222fc6';
const REPORT_BRANCH = 'jh-agent-report-grok';

function git(cwd: string, args: readonly string[], input?: Buffer | string, extraEnv?: Record<string, string>): { stdout: string; stderr: string; status: number } {
  const result = spawnSync('git', ['-c', 'safe.directory=*', ...args], {
    cwd,
    encoding: 'utf8',
    input,
    env: { ...process.env, ...extraEnv },
    maxBuffer: 8 * 1024 * 1024,
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

const testGitRunner: GitRunner = (cwd, args, input, extraEnv) => git(cwd, args, input, extraEnv);

function gitOk(cwd: string, args: readonly string[], input?: Buffer | string): string {
  const result = git(cwd, args, input);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

async function bareRemote(): Promise<{ remote: string; root: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(path.join(tmpdir(), 'jh-report-remote-'));
  const remote = path.join(root, 'origin.git');
  const seed = path.join(root, 'seed');
  gitOk(root, ['init', '--bare', '-b', 'main', remote]);
  gitOk(root, ['init', '-b', 'main', seed]);
  gitOk(seed, ['config', 'user.name', 'Seed']);
  gitOk(seed, ['config', 'user.email', 'seed@example.com']);
  await writeFile(path.join(seed, 'README.md'), 'seed\n', 'utf8');
  gitOk(seed, ['add', 'README.md']);
  gitOk(seed, ['commit', '-m', 'seed']);
  gitOk(seed, ['remote', 'add', 'origin', remote]);
  gitOk(seed, ['push', 'origin', 'HEAD:refs/heads/main']);
  return { remote, root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

function report(agent: AgentReportFields['AGENT'], taskId: string, utc: string, work = 'Published an agent report.'): string {
  const fields: AgentReportFields = {
    AGENT: agent,
    TASK_ID: taskId,
    UTC: utc,
    REPOSITORY: PUBLISHER_REPOSITORY,
    OBSERVED_MAIN_SHA: SHA,
    SOURCE_REFS: 'issue 297',
    WORK_COMPLETED: work,
    TESTS: 'Temporary git repositories.',
    CI: 'Offline.',
    CODE_CHANGES: 'Report files only.',
    GITHUB_MUTATIONS: 'Report branch commit.',
    VERDICT: 'PASS',
    BLOCKERS: 'None.',
    UNKNOWNS: 'None.',
    NEXT_ACTION: 'Read latest.md on the agent branch.',
    EVIDENCE_LINKS: 'https://github.com/RocketDelivery2/github-copilot-jackhammer-service/issues/297',
  };
  return renderAgentReport(fields);
}

async function publish(remoteUrl: string, scratchDir: string, taskId: string, utc: string, options: {
  agent?: ReportAgent;
  reportUtf8?: string;
  beforeFetch?: () => void;
  beforePush?: () => void;
  afterFinalSnapshotCheckBeforePush?: () => void;
  revisionApproved?: boolean;
  expectedSnapshot?: { mainSha: string; reportBranchSha: string | null; taskAlreadyPublished: boolean };
  gitRunner?: GitRunner;
} = {}) {
  const agent = options.agent ?? 'grok';
  return publishAgentReportCore({
    agent,
    taskId,
    reportUtf8: options.reportUtf8 ?? report(agent, taskId, utc),
    remoteUrl,
    scratchDir,
    gitRunner: options.gitRunner ?? testGitRunner,
    revisionApproved: options.revisionApproved,
    expectedSnapshot: options.expectedSnapshot,
    beforeFetch: options.beforeFetch,
    beforePush: options.beforePush,
    afterFinalSnapshotCheckBeforePush: options.afterFinalSnapshotCheckBeforePush,
  });
}

function remoteRef(remote: string, branch: string): string | null {
  const result = git(remote, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  return result.status === 0 ? result.stdout.trim() : null;
}

function addConcurrentCommit(remote: string, root: string, branch: string, fromBranch: string): void {
  const side = path.join(root, `side-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  gitOk(root, ['clone', '--quiet', '--branch', fromBranch, remote, side]);
  gitOk(side, ['config', 'user.name', 'Concurrent Writer']);
  gitOk(side, ['config', 'user.email', 'concurrent@example.com']);
  gitOk(side, ['commit', '--allow-empty', '-m', 'concurrent write']);
  gitOk(side, ['push', 'origin', `HEAD:refs/heads/${branch}`]);
}

async function addGitTreeEntry(remote: string, root: string, branch: string, mode: string, entryPath: string, value: string): Promise<void> {
  const work = path.join(root, `tree-${Math.random().toString(16).slice(2)}`);
  gitOk(root, ['clone', '--quiet', '--branch', 'main', remote, work]);
  gitOk(work, ['config', 'user.name', 'Tree Fixture']);
  gitOk(work, ['config', 'user.email', 'tree@example.com']);
  const blob = gitOk(work, ['hash-object', '-w', '--stdin'], Buffer.from(value, 'utf8'));
  gitOk(work, ['update-index', '--add', '--cacheinfo', `${mode},${blob},${entryPath}`]);
  const tree = gitOk(work, ['write-tree']);
  const commit = gitOk(work, ['-c', 'user.name=Tree Fixture', '-c', 'user.email=tree@example.com', 'commit-tree', tree, '-p', 'HEAD', '-m', 'malicious tree fixture']);
  gitOk(work, ['update-ref', `refs/heads/${branch}`, commit]);
  gitOk(work, ['push', 'origin', `${commit}:refs/heads/${branch}`]);
}

function lsTreeEntries(remote: string, commit: string): string[] {
  const result = git(remote, ['ls-tree', '-r', '--full-tree', commit]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.split(/\r?\n/).filter(Boolean).sort();
}

test('publishes an object-only commit with exactly two regular report files and isolates agent branches', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const grok = await publish(remote, path.join(root, 'scratch-grok'), 'JH-R018-REPORT', '2026-12-04T06:00:00Z');
    assert.equal(grok.ok, true, JSON.stringify(grok));
    if (!grok.ok) return;
    const entries = lsTreeEntries(remote, grok.commit);
    assert.deepEqual(entries.map(line => line.slice(line.indexOf('\t') + 1)).sort(), [
      'README.md',
      'agent-reports/grok/history/20261204T060000Z-JH-R018-REPORT.md',
      'agent-reports/grok/latest.md',
    ]);
    assert(entries.every(line => !line.includes('120000') && !line.includes('100755')));

    const claude = await publish(remote, path.join(root, 'scratch-claude'), 'CLAUDE-1', '2026-12-04T06:05:00Z', { agent: 'claude' });
    assert.equal(claude.ok, true);
    const claudeEntries = lsTreeEntries(remote, 'refs/heads/jh-agent-report-claude');
    assert(claudeEntries.some(line => line.endsWith('\tagent-reports/claude/latest.md')));
    assert.equal(claudeEntries.some(line => line.includes('agent-reports/grok/')), false);
    const grokLatest = git(remote, ['show', `${grok.commit}:agent-reports/grok/latest.md`]);
    assert.equal(grokLatest.status, 0);
    assert.match(grokLatest.stdout, /^AGENT: grok$/m);
  } finally {
    await cleanup();
  }
});

test('rejects credentials and mismatched repository reports before any remote ref changes', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const mainBefore = remoteRef(remote, 'main');
    const leaked = report('grok', 'JH-SECRET', '2026-12-04T06:10:00Z').replace('issue 297', 'ghp_exampletokenvalue');
    const rejected = await publish(remote, path.join(root, 'scratch-secret'), 'JH-SECRET', '2026-12-04T06:10:00Z', { reportUtf8: leaked });
    assert.equal(rejected.ok, false);
    if (!rejected.ok) {
      assert.equal(rejected.code, 'SANITIZATION_REJECTED');
      assert.equal(JSON.stringify(rejected).includes('ghp_exampletokenvalue'), false);
    }

    const wrongRepo = report('grok', 'JH-WRONG-REPO', '2026-12-04T06:11:00Z').replace(PUBLISHER_REPOSITORY, 'attacker/other-repository');
    const mismatch = await publish(remote, path.join(root, 'scratch-mismatch'), 'JH-WRONG-REPO', '2026-12-04T06:11:00Z', { reportUtf8: wrongRepo });
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.equal(mismatch.code, 'DESTINATION_MISMATCH');
    assert.equal(remoteRef(remote, 'main'), mainBefore);
    assert.equal(remoteRef(remote, REPORT_BRANCH), null);
  } finally {
    await cleanup();
  }
});

test('rejects cross-agent identity claims before creating scratch state or querying remote refs', async () => {
  const { remote, root, cleanup } = await bareRemote();
  const scratch = path.join(root, 'cross-agent-scratch');
  try {
    const mainBefore = remoteRef(remote, 'main');
    const result = await publish(remote, scratch, 'JH-CROSS-AGENT', '2026-12-04T06:12:00Z', {
      agent: 'codex',
      reportUtf8: report('grok', 'JH-CROSS-AGENT', '2026-12-04T06:12:00Z'),
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, 'AGENT_NOT_ALLOWED');
    assert.equal(existsSync(scratch), false);
    assert.equal(remoteRef(remote, 'main'), mainBefore);
    assert.equal(remoteRef(remote, 'jh-agent-report-codex'), null);
    assert.equal(remoteRef(remote, 'jh-agent-report-grok'), null);
  } finally {
    await cleanup();
  }
});

test('confirmation binds the exact payload digest, repository, task identity, and observed refs', () => {
  const prepared = prepareAgentReport(Buffer.from(report('grok', 'JH-OK', '2026-12-04T06:00:00Z')), 'grok', 'JH-OK');
  const snapshot = { mainSha: SHA, reportBranchSha: null, taskAlreadyPublished: false };
  const prompt = {
    agent: 'grok' as const,
    taskId: 'JH-OK',
    file: 'report.md',
    prepared,
    snapshot,
    revisionRequired: false,
    confirmation: publicationConfirmation('grok', 'JH-OK', prepared, snapshot, false),
  };
  assert.equal(isPublicationConfirmation(false, prompt.confirmation, prompt), false);
  assert.equal(isPublicationConfirmation(true, prompt.confirmation.replace(prepared.sha256, '0'.repeat(64)), prompt), false);
  assert.equal(isPublicationConfirmation(true, prompt.confirmation.replace('JH-OK', 'JH-WRONG'), prompt), false);
  assert.equal(isPublicationConfirmation(true, prompt.confirmation, prompt), true);
  const rendered = renderPublicationPrompt(prompt);
  assert.match(rendered, /SHA-256:/);
  assert.match(rendered, /RocketDelivery2\/github-copilot-jackhammer-service/);
  assert.match(rendered, /jh-agent-report-grok @ ABSENT/);
  assert.ok(prompt.confirmation.includes(prepared.sha256));
});

test('rejects every GitHub token family embedded in report text without creating a report ref', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const mainBefore = remoteRef(remote, 'main');
    const prefixes = ['ghp', 'gho', 'ghu', 'ghs', 'ghr', 'github_pat'];
    let fixture = 0;
    for (const prefix of prefixes) {
      const token = `${prefix}_${'Ab1'.repeat(12)}`;
      for (const embedded of [`_${token}`, `letter${token}`]) {
        fixture += 1;
        const taskId = `JH-TOKEN-${fixture}`;
        const leaked = report('grok', taskId, '2026-12-04T06:15:00Z').replace('issue 297', embedded);
        const rejected = await publish(remote, path.join(root, `scratch-token-${fixture}`), taskId, '2026-12-04T06:15:00Z', { reportUtf8: leaked });
        assert.equal(rejected.ok, false);
        if (!rejected.ok) assert.equal(rejected.code, 'SANITIZATION_REJECTED');
        assert.equal(JSON.stringify(rejected).includes(token), false);
      }
    }
    assert.equal(remoteRef(remote, 'main'), mainBefore);
    assert.equal(remoteRef(remote, REPORT_BRANCH), null);
  } finally {
    await cleanup();
  }
});

test('preserves immutable archive identities and permits a distinct timestamp revision under one task ID', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const first = await publish(remote, path.join(root, 'rev-1'), 'JH-REVISE', '2026-12-04T06:20:00Z', { reportUtf8: report('grok', 'JH-REVISE', '2026-12-04T06:20:00Z', 'Revision one.') });
    assert.equal(first.ok, true);
    const duplicate = await publish(remote, path.join(root, 'duplicate'), 'JH-REVISE', '2026-12-04T06:20:00Z', { reportUtf8: report('grok', 'JH-REVISE', '2026-12-04T06:20:00Z', 'Conflicting duplicate.') });
    assert.equal(duplicate.ok, false);
    if (!duplicate.ok) assert.equal(duplicate.code, 'HISTORY_EXISTS');
    const beforeRevision = remoteRef(remote, REPORT_BRANCH);
    const denied = await publish(remote, path.join(root, 'rev-denied'), 'JH-REVISE', '2026-12-04T06:21:00Z', { reportUtf8: report('grok', 'JH-REVISE', '2026-12-04T06:21:00Z', 'Revision two.') });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.code, 'REVISION_APPROVAL_REQUIRED');
    assert.equal(remoteRef(remote, REPORT_BRANCH), beforeRevision);
    const second = await publish(remote, path.join(root, 'rev-2'), 'JH-REVISE', '2026-12-04T06:21:00Z', { reportUtf8: report('grok', 'JH-REVISE', '2026-12-04T06:21:00Z', 'Revision two.'), revisionApproved: true });
    assert.equal(second.ok, true);
    if (!second.ok) return;
    const names = lsTreeEntries(remote, second.commit).map(line => line.slice(line.indexOf('\t') + 1));
    assert(names.includes('agent-reports/grok/history/20261204T062000Z-JH-REVISE.md'));
    assert(names.includes('agent-reports/grok/history/20261204T062100Z-JH-REVISE.md'));
    const latest = git(remote, ['show', `${second.commit}:agent-reports/grok/latest.md`]);
    assert.match(latest.stdout, /^WORK_COMPLETED: Revision two\.$/m);
  } finally {
    await cleanup();
  }
});

test('binds revision approval to the observed report branch and denies a stale snapshot', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const first = await publish(remote, path.join(root, 'snapshot-first'), 'JH-SNAPSHOT-REV', '2026-12-04T07:30:00Z');
    assert.equal(first.ok, true);
    const inspection = await inspectAgentReportPublicationState({
      agent: 'grok',
      taskId: 'JH-SNAPSHOT-REV',
      utc: '2026-12-04T07:31:00Z',
      remoteUrl: remote,
      scratchDir: path.join(root, 'inspection'),
      gitRunner: testGitRunner,
    });
    assert.equal(inspection.ok, true);
    if (!inspection.ok) return;
    assert.equal(inspection.snapshot.taskAlreadyPublished, true);
    const before = remoteRef(remote, REPORT_BRANCH);
    addConcurrentCommit(remote, root, REPORT_BRANCH, REPORT_BRANCH);
    const stale = await publish(remote, path.join(root, 'stale-snapshot'), 'JH-SNAPSHOT-REV', '2026-12-04T07:31:00Z', {
      expectedSnapshot: inspection.snapshot,
      revisionApproved: true,
    });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.code, 'REMOTE_STATE_CHANGED');
    assert.notEqual(remoteRef(remote, REPORT_BRANCH), before);
    assert.equal(git(remote, ['show', '-s', '--format=%s', `refs/heads/${REPORT_BRANCH}`]).stdout.trim(), 'concurrent write');
  } finally {
    await cleanup();
  }
});

test('refuses to show an operator approval prompt for a moving remote snapshot', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const inspection = await inspectAgentReportPublicationState({
      agent: 'grok',
      taskId: 'JH-INSPECT-RACE',
      utc: '2026-12-04T07:32:00Z',
      remoteUrl: remote,
      scratchDir: path.join(root, 'inspection-race'),
      gitRunner: testGitRunner,
      afterFetchBeforeRecheck: () => addConcurrentCommit(remote, root, 'main', 'main'),
    });
    assert.equal(inspection.ok, false);
    if (!inspection.ok) assert.equal(inspection.code, 'REMOTE_STATE_CHANGED');
    assert.equal(remoteRef(remote, REPORT_BRANCH), null);
  } finally {
    await cleanup();
  }
});

test('does not recreate an archive identity removed from the current tree but present in reachable history', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const first = await publish(remote, path.join(root, 'first'), 'JH-ARCHIVE-REPLAY', '2026-12-04T06:22:00Z');
    assert.equal(first.ok, true);
    if (!first.ok) return;
    const archive = 'agent-reports/grok/history/20261204T062200Z-JH-ARCHIVE-REPLAY.md';
    const edit = path.join(root, 'remove-archive');
    gitOk(root, ['clone', '--quiet', '--branch', REPORT_BRANCH, remote, edit]);
    gitOk(edit, ['rm', '--', archive]);
    gitOk(edit, ['config', 'user.name', 'Archive Deleter']);
    gitOk(edit, ['config', 'user.email', 'archive@example.com']);
    gitOk(edit, ['commit', '-m', 'remove current archive entry']);
    gitOk(edit, ['push', 'origin', `HEAD:refs/heads/${REPORT_BRANCH}`]);
    const before = remoteRef(remote, REPORT_BRANCH);

    const duplicate = await publish(remote, path.join(root, 'retry'), 'JH-ARCHIVE-REPLAY', '2026-12-04T06:22:00Z', {
      reportUtf8: report('grok', 'JH-ARCHIVE-REPLAY', '2026-12-04T06:22:00Z', 'conflicting replay'),
    });
    assert.equal(duplicate.ok, false);
    if (!duplicate.ok) assert.equal(duplicate.code, 'HISTORY_EXISTS');
    assert.equal(remoteRef(remote, REPORT_BRANCH), before);
  } finally {
    await cleanup();
  }
});

test('rejects a duplicate identity recorded in latest.md even when its archive is absent', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const existing = report('grok', 'JH-LATEST-IDENTITY', '2026-12-04T06:23:00Z', 'first record');
    await addGitTreeEntry(remote, root, REPORT_BRANCH, '100644', 'agent-reports/grok/latest.md', existing);
    const before = remoteRef(remote, REPORT_BRANCH);
    const duplicate = await publish(remote, path.join(root, 'retry'), 'JH-LATEST-IDENTITY', '2026-12-04T06:23:00Z', {
      reportUtf8: report('grok', 'JH-LATEST-IDENTITY', '2026-12-04T06:23:00Z', 'different record'),
    });
    assert.equal(duplicate.ok, false);
    if (!duplicate.ok) assert.equal(duplicate.code, 'HISTORY_EXISTS');
    assert.equal(remoteRef(remote, REPORT_BRANCH), before);
  } finally {
    await cleanup();
  }
});

test('rejects symlinked and executable remote tree entries without touching an outside sentinel or changing the ref', async () => {
  for (const [mode, entryPath] of [
    ['120000', 'agent-reports/grok'],
    ['120000', 'agent-reports/grok/latest.md'],
    ['120000', 'agent-reports/grok/history'],
    ['100755', 'agent-reports/grok/latest.md'],
  ] as const) {
    const { remote, root, cleanup } = await bareRemote();
    const outside = path.join(root, 'outside-sentinel.txt');
    await writeFile(outside, 'must remain unchanged\n', 'utf8');
    try {
      await addGitTreeEntry(remote, root, REPORT_BRANCH, mode, entryPath, '../../../../outside-sentinel.txt');
      const before = remoteRef(remote, REPORT_BRANCH);
      const result = await publish(remote, path.join(root, 'publish-scratch'), 'JH-UNSAFE', '2026-12-04T06:30:00Z');
      assert.equal(result.ok, false, `${mode} ${entryPath}`);
      if (!result.ok) assert.equal(result.code, 'UNSAFE_REMOTE_TREE', `${mode} ${entryPath}`);
      assert.equal(remoteRef(remote, REPORT_BRANCH), before, `${mode} ${entryPath}`);
      assert.equal(await readFile(outside, 'utf8'), 'must remain unchanged\n');
    } finally {
      await cleanup();
    }
  }
});

test('distinguishes confirmed absence from failed, malformed, or ambiguous remote state', async () => {
  const absent = interpretLsRemote(2, '', '', 'refs/heads/new');
  assert.deepEqual(absent, { ok: true, sha: null });
  for (const state of [
    interpretLsRemote(2, '', 'fatal: transport failed', 'refs/heads/new'),
    interpretLsRemote(128, '', 'authentication failed', 'refs/heads/new'),
    interpretLsRemote(0, `${'a'.repeat(40)}\trefs/heads/new\n${'b'.repeat(40)}\trefs/heads/new\n`, '', 'refs/heads/new'),
    interpretLsRemote(0, `${'a'.repeat(40)}\trefs/heads/other\n`, '', 'refs/heads/new'),
  ]) {
    assert.equal(state.ok, false);
    if (!state.ok) assert.equal(state.failure.code, 'REMOTE_STATE_UNKNOWN');
  }
  assert.equal(pushOutcomeIsConfirmed('a'.repeat(40), 'a'.repeat(40)), true);
  assert.equal(pushOutcomeIsConfirmed(null, 'a'.repeat(40)), false);
  assert.equal(pushOutcomeIsConfirmed('b'.repeat(40), 'a'.repeat(40)), false);

  const { remote, root, cleanup } = await bareRemote();
  try {
    const absentPath = path.join(root, 'absent.git');
    const result = await publish(absentPath, path.join(root, 'scratch-absent'), 'JH-NETWORK-FAIL', '2026-12-04T06:40:00Z');
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, 'REMOTE_STATE_UNKNOWN');
    assert.equal(remoteRef(remote, REPORT_BRANCH), null);
  } finally {
    await cleanup();
  }
});

test('fails closed when a fetched object is missing after a previously valid ref advertisement', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const result = await publish(remote, path.join(root, 'scratch-fetch-failure'), 'JH-FETCH-FAIL', '2026-12-04T06:45:00Z', {
      beforeFetch: () => {
        const refPath = path.join(remote, 'refs', 'heads', 'main');
        writeFileSync(refPath, `${'f'.repeat(40)}\n`);
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, 'GIT_FAILED');
    assert.equal(remoteRef(remote, REPORT_BRANCH), null);
  } finally {
    await cleanup();
  }
});

test('rejects a remote ref update between advertisement and fetch', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const mainBefore = remoteRef(remote, 'main');
    const result = await publish(remote, path.join(root, 'scratch'), 'JH-FETCH-RACE', '2026-12-04T06:50:00Z', {
      beforeFetch: () => addConcurrentCommit(remote, root, 'main', 'main'),
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, 'REMOTE_STATE_CHANGED');
    assert.notEqual(remoteRef(remote, 'main'), mainBefore);
    assert.equal(remoteRef(remote, REPORT_BRANCH), null);
  } finally {
    await cleanup();
  }
});

test('rejects concurrent report-branch creation and divergence without overwriting remote history', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const created = await publish(remote, path.join(root, 'scratch-create-race'), 'JH-CREATE-RACE', '2026-12-04T07:00:00Z', {
      beforePush: () => addConcurrentCommit(remote, root, REPORT_BRANCH, 'main'),
    });
    assert.equal(created.ok, false);
    if (!created.ok) assert.equal(created.code, 'REMOTE_DIVERGENCE');
    const concurrentTip = remoteRef(remote, REPORT_BRANCH);
    assert.notEqual(concurrentTip, null);
    assert.equal(git(remote, ['show', '-s', '--format=%s', concurrentTip!]).stdout.trim(), 'concurrent write');

    const first = await publish(remote, path.join(root, 'scratch-first'), 'JH-BASE', '2026-12-04T07:01:00Z');
    assert.equal(first.ok, true);
    const before = remoteRef(remote, REPORT_BRANCH);
    const diverged = await publish(remote, path.join(root, 'scratch-diverged'), 'JH-DIVERGED', '2026-12-04T07:02:00Z', {
      beforePush: () => addConcurrentCommit(remote, root, REPORT_BRANCH, REPORT_BRANCH),
    });
    assert.equal(diverged.ok, false);
    if (!diverged.ok) assert.equal(diverged.code, 'REMOTE_DIVERGENCE');
    assert.notEqual(remoteRef(remote, REPORT_BRANCH), before);
    assert.equal(git(remote, ['show', '-s', '--format=%s', 'refs/heads/jh-agent-report-grok']).stdout.trim(), 'concurrent write');
  } finally {
    await cleanup();
  }
});

test('detects main movement after the final snapshot check and marks successful publication for reconciliation', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const observedMain = remoteRef(remote, 'main')!;
    const result = await publish(remote, path.join(root, 'scratch-final-main-race'), 'JH-MAIN-FINAL-RACE', '2026-12-04T07:05:00Z', {
      expectedSnapshot: { mainSha: observedMain, reportBranchSha: null, taskAlreadyPublished: false },
      afterFinalSnapshotCheckBeforePush: () => addConcurrentCommit(remote, root, 'main', 'main'),
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    if (!result.ok) return;
    assert.equal(result.observedMainSha, observedMain);
    assert.notEqual(result.currentMainSha, observedMain);
    assert.equal(result.reconciliationRequired, true);
    assert.equal(remoteRef(remote, 'main'), result.currentMainSha);
    assert.equal(remoteRef(remote, REPORT_BRANCH), result.commit);
    assert.equal(git(remote, ['show', '-s', '--format=%P', result.commit]).stdout.trim(), observedMain);
  } finally {
    await cleanup();
  }
});

test('reconciles an accepted push with a simulated client-side failure exactly once', async () => {
  const { remote, root, cleanup } = await bareRemote();
  let pushCalls = 0;
  const acceptThenLoseClientResult: GitRunner = (cwd, args, input, extraEnv) => {
    const result = testGitRunner(cwd, args, input, extraEnv);
    if (args.includes('push')) {
      pushCalls += 1;
      return { ...result, status: 1, stderr: 'synthetic connection loss after server acceptance' };
    }
    return result;
  };
  try {
    const result = await publish(remote, path.join(root, 'scratch-ambiguous-push'), 'JH-AMBIGUOUS-PUSH', '2026-12-04T07:06:00Z', {
      gitRunner: acceptThenLoseClientResult,
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(pushCalls, 1);
    if (result.ok) assert.equal(remoteRef(remote, REPORT_BRANCH), result.commit);
  } finally {
    await cleanup();
  }
});

test('classifies timed out and over-limit Git operations without attempting publication', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const timeoutRunner: GitRunner = () => ({ status: 1, stdout: '', stderr: '', timedOut: true, terminationConfirmed: true });
    const timedOut = await publish(remote, path.join(root, 'scratch-timeout'), 'JH-TIMEOUT', '2026-12-04T07:07:00Z', { gitRunner: timeoutRunner });
    assert.equal(timedOut.ok, false);
    if (!timedOut.ok) assert.equal(timedOut.code, 'GIT_TIMEOUT');
    assert.equal(remoteRef(remote, REPORT_BRANCH), null);

    const overflowRunner: GitRunner = () => ({ status: 1, stdout: '', stderr: '', outputOverflow: true, terminationConfirmed: true });
    const overflow = await publish(remote, path.join(root, 'scratch-overflow'), 'JH-OVERFLOW', '2026-12-04T07:08:00Z', { gitRunner: overflowRunner });
    assert.equal(overflow.ok, false);
    if (!overflow.ok) assert.equal(overflow.code, 'GIT_OUTPUT_LIMIT');
    assert.equal(remoteRef(remote, REPORT_BRANCH), null);
  } finally {
    await cleanup();
  }
});

test('suppresses arbitrary helper diagnostics so unknown credential formats cannot leak', async () => {
  const { remote, root, cleanup } = await bareRemote();
  const syntheticCredential = 'synthetic-operator-secret-not-a-token-format';
  try {
    const failingRunner: GitRunner = () => ({ status: 7, stdout: '', stderr: `credential helper failed with ${syntheticCredential}` });
    const result = await publish(remote, path.join(root, 'scratch-secret-output'), 'JH-SECRET-OUTPUT', '2026-12-04T07:09:00Z', {
      gitRunner: failingRunner,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, 'GIT_FAILED');
      assert.equal(result.message.includes(syntheticCredential), false);
      assert.match(result.message, /raw output was suppressed/);
    }
    assert.equal(remoteRef(remote, REPORT_BRANCH), null);
  } finally {
    await cleanup();
  }
});

test('limits publication to one report branch despite inherited mirror, tag, and submodule push settings', async () => {
  const { remote, root, cleanup } = await bareRemote();
  const originalGlobalConfig = process.env.GIT_CONFIG_GLOBAL;
  const globalConfig = path.join(root, 'hostile-global.gitconfig');
  const tagger = path.join(root, 'tagger');
  try {
    gitOk(root, ['clone', '--quiet', '--branch', 'main', remote, tagger]);
    gitOk(tagger, ['config', 'user.name', 'Tag Fixture']);
    gitOk(tagger, ['config', 'user.email', 'tag-fixture@example.com']);
    gitOk(tagger, ['tag', '-a', 'fixture-tag', '-m', 'fixture']);
    gitOk(tagger, ['push', 'origin', 'refs/tags/fixture-tag']);
    const before = git(remote, ['show-ref', '--heads', '--tags']);
    assert.equal(before.status, 0);

    gitOk(root, ['config', '--file', globalConfig, 'remote.origin.mirror', 'true']);
    gitOk(root, ['config', '--file', globalConfig, 'push.followTags', 'true']);
    gitOk(root, ['config', '--file', globalConfig, 'push.recurseSubmodules', 'on-demand']);
    process.env.GIT_CONFIG_GLOBAL = globalConfig;

    const result = await publish(remote, path.join(root, 'scratch'), 'JH-SINGLE-REF', '2026-12-04T07:10:00Z');
    assert.equal(result.ok, true);
    const after = git(remote, ['show-ref', '--heads', '--tags']);
    assert.equal(after.status, 0);
    const afterRefs = after.stdout.split(/\r?\n/).filter(Boolean).sort();
    const beforeRefs = before.stdout.split(/\r?\n/).filter(Boolean).sort();
    assert.deepEqual(afterRefs.filter(line => !line.endsWith(`refs/heads/${REPORT_BRANCH}`)), beforeRefs);
    assert.equal(afterRefs.filter(line => line.endsWith(`refs/heads/${REPORT_BRANCH}`)).length, 1);
  } finally {
    if (originalGlobalConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = originalGlobalConfig;
    await cleanup();
  }
});

test('classifies a simulated server write denial and confirms no remote publication', async () => {
  const { remote, root, cleanup } = await bareRemote();
  try {
    const mainBefore = remoteRef(remote, 'main');
    const hookPath = path.join(remote, 'hooks', 'pre-receive');
    await mkdir(path.dirname(hookPath), { recursive: true });
    await writeFile(hookPath, '#!/bin/sh\necho "permission denied: simulated write restriction" >&2\nexit 1\n', 'utf8');
    await chmod(hookPath, 0o755);
    const result = await publish(remote, path.join(root, 'scratch-denied'), 'JH-DENIED', '2026-12-04T07:20:00Z');
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, 'WRITE_FORBIDDEN');
    assert.equal(remoteRef(remote, 'main'), mainBefore);
    assert.equal(remoteRef(remote, REPORT_BRANCH), null);
  } finally {
    await cleanup();
  }
});

test('validates numeric GitHub repository identity and effective fetch/push destinations before publication', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'jh-report-origin-'));
  const repo = path.join(root, 'caller');
  await mkdir(repo);
  gitOk(repo, ['init', '-b', 'main']);
  gitOk(repo, ['remote', 'add', 'origin', PUBLISHER_CANONICAL_REMOTE]);
  let calls = 0;
  const goodFetcher: typeof fetch = async (input, init) => {
    calls += 1;
    assert.equal(String(input), `https://api.github.com/repos/${PUBLISHER_REPOSITORY}`);
    assert.equal(init?.method, 'GET');
    return new Response(JSON.stringify({ id: PUBLISHER_REPOSITORY_ID, full_name: PUBLISHER_REPOSITORY }), { status: 200 });
  };
  try {
    const valid = await validateProductionDestination(goodFetcher);
    assert.deepEqual(valid, { ok: true });
    assert.equal(calls, 1);

    const wrongId = await validateProductionDestination(async () => new Response(
      JSON.stringify({ id: 17, full_name: PUBLISHER_REPOSITORY }), { status: 200 },
    ));
    assert.equal(wrongId.ok, false);
    if (!wrongId.ok) assert.equal(wrongId.code, 'DESTINATION_MISMATCH');

    const failedApi = await validateProductionDestination(async () => new Response('unavailable', { status: 503 }));
    assert.equal(failedApi.ok, false);
    if (!failedApi.ok) assert.equal(failedApi.code, 'DESTINATION_UNVERIFIED');

    gitOk(repo, ['config', '--add', 'remote.origin.pushurl', 'file:///tmp/untrusted-push.git']);
    calls = 0;
    const fixedDestination = await validateProductionDestination(goodFetcher);
    assert.deepEqual(fixedDestination, { ok: true });
    assert.equal(calls, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
