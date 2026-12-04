import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { renderAgentReport, type AgentReportFields } from './report-document.js';
import { githubRepoSlug, publishAgentReport } from './publish-agent-report.js';

const SHA = 'cb97f9330c4a370630460a6191822fdadb14bc58';

function git(cwd: string, args: readonly string[]): void {
  const result = spawnSync('git', ['-c', 'safe.directory=*', ...args], {
    cwd,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

async function bareRemote(): Promise<{ remote: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(path.join(tmpdir(), 'jh-report-remote-'));
  const remote = path.join(root, 'origin.git');
  const seed = path.join(root, 'seed');
  git(root, ['init', '--bare', '-b', 'main', remote]);
  git(root, ['init', '-b', 'main', seed]);
  git(seed, ['config', 'user.name', 'Seed']);
  git(seed, ['config', 'user.email', 'seed@example.com']);
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path.join(seed, 'README.md'), 'seed\n', 'utf8');
  git(seed, ['add', 'README.md']);
  git(seed, ['commit', '-m', 'seed']);
  git(seed, ['remote', 'add', 'origin', remote]);
  git(seed, ['push', 'origin', 'HEAD:refs/heads/main']);
  return { remote, cleanup: () => rm(root, { recursive: true, force: true }) };
}

function report(agent: AgentReportFields['AGENT'], taskId: string, utc: string): string {
  const fields: AgentReportFields = {
    AGENT: agent,
    TASK_ID: taskId,
    UTC: utc,
    REPOSITORY: 'RocketDelivery2/github-copilot-jackhammer-service',
    OBSERVED_MAIN_SHA: SHA,
    SOURCE_REFS: 'issue 297',
    WORK_COMPLETED: 'Published an agent report.',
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

test('publishes one atomic commit and leaves another agent branch untouched', async () => {
  const { remote, cleanup } = await bareRemote();
  const scratch = await mkdtemp(path.join(tmpdir(), 'jh-report-scratch-'));
  try {
    const grok = await publishAgentReport({
      agent: 'grok',
      taskId: 'JH-R017-BACKFILL',
      reportUtf8: report('grok', 'JH-R017-BACKFILL', '2026-12-04T06:00:00Z'),
      remoteUrl: remote,
      scratchDir: path.join(scratch, 'grok'),
    });
    assert.equal(grok.ok, true);
    if (!grok.ok) return;
    const names = spawnSync('git', ['ls-tree', '-r', '--name-only', grok.commit], {
      cwd: remote,
      encoding: 'utf8',
    });
    assert.equal(names.status, 0);
    assert.deepEqual(names.stdout.trim().split('\n').sort(), [
      'README.md',
      'agent-reports/grok/history/20261204T060000Z-JH-R017-BACKFILL.md',
      'agent-reports/grok/latest.md',
    ]);

    const claude = await publishAgentReport({
      agent: 'claude',
      taskId: 'CLAUDE-1',
      reportUtf8: report('claude', 'CLAUDE-1', '2026-12-04T06:05:00Z'),
      remoteUrl: remote,
      scratchDir: path.join(scratch, 'claude'),
    });
    assert.equal(claude.ok, true);
    const grokLatest = spawnSync('git', ['show', `${grok.commit}:agent-reports/grok/latest.md`], {
      cwd: remote,
      encoding: 'utf8',
    });
    assert.match(grokLatest.stdout, /^AGENT: grok$/m);
    const claudeBranch = spawnSync('git', ['ls-tree', '-r', '--name-only', 'refs/heads/jh-agent-report-claude'], {
      cwd: remote,
      encoding: 'utf8',
    });
    assert.equal(claudeBranch.stdout.includes('agent-reports/grok/'), false);
    assert.equal(claudeBranch.stdout.includes('agent-reports/claude/latest.md'), true);
  } finally {
    await rm(scratch, { recursive: true, force: true });
    await cleanup();
  }
});

test('refuses secrets, history overwrite, and non-fast-forward pushes', async () => {
  const { remote, cleanup } = await bareRemote();
  const scratch = await mkdtemp(path.join(tmpdir(), 'jh-report-fail-'));
  try {
    const leaked = report('grok', 'JH-SECRET', '2026-12-04T06:10:00Z').replace(
      'issue 297',
      'ghp_exampletokenvalue',
    );
    const rejected = await publishAgentReport({
      agent: 'grok',
      taskId: 'JH-SECRET',
      reportUtf8: leaked,
      remoteUrl: remote,
      scratchDir: path.join(scratch, 'secret'),
    });
    assert.equal(rejected.ok, false);
    if (!rejected.ok) {
      assert.equal(rejected.code, 'SANITIZATION_REJECTED');
      assert.equal(JSON.stringify(rejected).includes('ghp_exampletokenvalue'), false);
    }
    const branches = spawnSync('git', ['branch'], { cwd: remote, encoding: 'utf8' });
    assert.equal(branches.stdout.includes('jh-agent-report-grok'), false);

    const first = await publishAgentReport({
      agent: 'grok',
      taskId: 'JH-ONCE',
      reportUtf8: report('grok', 'JH-ONCE', '2026-12-04T06:11:00Z'),
      remoteUrl: remote,
      scratchDir: path.join(scratch, 'once'),
    });
    assert.equal(first.ok, true);
    const again = await publishAgentReport({
      agent: 'grok',
      taskId: 'JH-ONCE',
      reportUtf8: report('grok', 'JH-ONCE', '2026-12-04T06:11:00Z'),
      remoteUrl: remote,
      scratchDir: path.join(scratch, 'twice'),
    });
    assert.equal(again.ok, false);
    if (!again.ok) assert.equal(again.code, 'HISTORY_EXISTS');

    const diverged = await publishAgentReport({
      agent: 'grok',
      taskId: 'JH-RACE',
      reportUtf8: report('grok', 'JH-RACE', '2026-12-04T06:12:00Z'),
      remoteUrl: remote,
      scratchDir: path.join(scratch, 'race'),
      beforePush: () => {
        const side = path.join(scratch, 'side');
        git(scratch, ['clone', '--quiet', '--branch', 'jh-agent-report-grok', remote, side]);
        git(side, ['config', 'user.name', 'Other']);
        git(side, ['config', 'user.email', 'other@example.com']);
        spawnSync('git', ['commit', '--allow-empty', '-m', 'side'], { cwd: side, encoding: 'utf8' });
        git(side, ['push', 'origin', 'HEAD:refs/heads/jh-agent-report-grok']);
      },
    });
    assert.equal(diverged.ok, false);
    if (!diverged.ok) assert.equal(diverged.code, 'REMOTE_DIVERGENCE');
    const tip = spawnSync('git', ['log', '-1', '--format=%s', 'refs/heads/jh-agent-report-grok'], {
      cwd: remote,
      encoding: 'utf8',
    });
    assert.equal(tip.stdout.trim(), 'side');
  } finally {
    await rm(scratch, { recursive: true, force: true });
    await cleanup();
  }
});

test('refuses to publish any GitHub token family and redacts tokens from git failures', async () => {
  const { remote, cleanup } = await bareRemote();
  const scratch = await mkdtemp(path.join(tmpdir(), 'jh-report-tokens-'));
  try {
    for (const prefix of ['ghp', 'gho', 'ghu', 'ghs', 'ghr', 'github_pat']) {
      const token = `${prefix}_${'Ab1'.repeat(12)}`;
      for (const [index, embedded] of [`_${token}`, `letter${token}`].entries()) {
        const leaked = report('grok', 'JH-TOKEN', '2026-12-04T06:14:00Z').replace('issue 297', embedded);
        const rejected = await publishAgentReport({
          agent: 'grok',
          taskId: 'JH-TOKEN',
          reportUtf8: leaked,
          remoteUrl: remote,
          scratchDir: path.join(scratch, `${prefix}-${index}`),
        });
        assert.equal(rejected.ok, false, `${prefix}-${index}`);
        if (!rejected.ok) assert.equal(rejected.code, 'SANITIZATION_REJECTED', `${prefix}-${index}`);
        assert.equal(JSON.stringify(rejected).includes(token), false, `${prefix}-${index}`);
      }
    }
    const branches = spawnSync('git', ['branch', '--list', 'jh-agent-report-*'], { cwd: remote, encoding: 'utf8' });
    assert.equal(branches.stdout.trim(), '');

    const token = `ghs_${'Ab1'.repeat(12)}`;
    const missingRemote = path.join(scratch, `prefix_${token}`, 'origin.git');
    const failed = await publishAgentReport({
      agent: 'grok',
      taskId: 'JH-REDACT',
      reportUtf8: report('grok', 'JH-REDACT', '2026-12-04T06:15:00Z'),
      remoteUrl: missingRemote,
      scratchDir: path.join(scratch, 'redact'),
    });
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.equal(failed.code, 'GIT_FAILED');
    assert.equal(JSON.stringify(failed).includes(token), false);
    if (!failed.ok) assert.match(failed.message, /\[REDACTED\]/);
  } finally {
    await rm(scratch, { recursive: true, force: true });
    await cleanup();
  }
});

test('fails closed when the remote rejects writes and redacts GitHub userinfo', async () => {
  const { remote, cleanup } = await bareRemote();
  const scratch = await mkdtemp(path.join(tmpdir(), 'jh-report-perm-'));
  try {
    const hookPath = path.join(remote, 'hooks', 'pre-receive');
    await mkdir(path.dirname(hookPath), { recursive: true });
    await writeFile(hookPath, '#!/bin/sh\necho "permission denied: simulated remote write restriction" >&2\nexit 1\n', 'utf8');
    await chmod(hookPath, 0o755);

    const result = await publishAgentReport({
      agent: 'codex',
      taskId: 'CODEX-1',
      reportUtf8: report('codex', 'CODEX-1', '2026-12-04T06:13:00Z'),
      remoteUrl: remote,
      scratchDir: path.join(scratch, 'perm'),
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, 'WRITE_FORBIDDEN');
    const published = spawnSync('git', ['--git-dir', remote, 'show-ref', '--verify', '--quiet', 'refs/heads/jh-agent-report-codex'], {
      encoding: 'utf8',
    });
    assert.equal(published.status, 1, published.stderr || published.stdout);
    assert.equal(githubRepoSlug('https://x-access-token:supersecret@github.com/RocketDelivery2/github-copilot-jackhammer-service.git'),
      'RocketDelivery2/github-copilot-jackhammer-service');
  } finally {
    await rm(scratch, { recursive: true, force: true });
    await cleanup();
  }
});
