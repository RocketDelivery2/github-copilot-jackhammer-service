import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  historyReportPath,
  isReportAgent,
  latestReportPath,
  parseAgentReport,
  redactUntrustedText,
  ReportDocumentError,
  reportBranchName,
  type ReportAgent,
} from './report-document.js';

const REPORT_COMMIT_NAME = 'Jackhammer Agent Report';
const REPORT_COMMIT_EMAIL = 'jackhammer-agent-report@users.noreply.github.com';

export type PublishSuccess = {
  ok: true;
  agent: ReportAgent;
  branch: string;
  commit: string;
  latestPath: string;
  historyPath: string;
  commitUrl: string | null;
  latestUrl: string | null;
};

export type PublishFailure = {
  ok: false;
  code: string;
  message: string;
};

export type PublishResult = PublishSuccess | PublishFailure;

export type PublishAgentReportOptions = {
  agent: ReportAgent;
  taskId: string;
  reportUtf8: string;
  remoteUrl: string;
  now?: Date;
  scratchDir: string;
  beforePush?: () => void;
};

type GitResult = {
  status: number;
  stdout: string;
  stderr: string;
};

export async function publishAgentReport(options: PublishAgentReportOptions): Promise<PublishResult> {
  const agent = options.agent;
  const branch = reportBranchName(agent);
  const stamp = options.now ?? new Date();
  let fields;
  try {
    fields = parseAgentReport(options.reportUtf8, agent);
  } catch (error) {
    return documentFailure(error);
  }
  if (fields.TASK_ID !== options.taskId) {
    return failure('REPORT_INVALID', 'TASK_ID argument does not match the report.');
  }

  const compactUtc = fields.UTC.replace(/[-:]/g, '');
  const latestPath = latestReportPath(agent);
  const historyPath = historyReportPath(agent, compactUtc, options.taskId);
  const cloneDir = path.join(options.scratchDir, 'clone');
  await mkdir(options.scratchDir, { recursive: true });

  const cloned = git(options.scratchDir, [
    'clone', '--quiet', '--no-tags', '--single-branch', '--branch', 'main',
    options.remoteUrl, cloneDir,
  ]);
  if (cloned.status !== 0) {
    return gitFailure(cloned);
  }

  const fetched = git(cloneDir, [
    'fetch', '--quiet', 'origin',
    `refs/heads/${branch}:refs/remotes/origin/${branch}`,
  ]);
  const remoteBranchExists = fetched.status === 0;
  const baseRef = remoteBranchExists ? `origin/${branch}` : 'origin/main';
  const switched = git(cloneDir, ['switch', '--detach', baseRef]);
  if (switched.status !== 0) {
    return gitFailure(switched);
  }
  const created = git(cloneDir, ['switch', '-c', branch]);
  if (created.status !== 0) {
    return gitFailure(created);
  }

  const headBranch = git(cloneDir, ['branch', '--show-current']);
  if (headBranch.status !== 0 || headBranch.stdout.trim() !== branch) {
    return failure('BRANCH_MISMATCH', 'Publisher is not on the agent report branch.');
  }

  const historyAbsolute = path.join(cloneDir, ...historyPath.split('/'));
  try {
    await readFile(historyAbsolute);
    return failure('HISTORY_EXISTS', 'Archive file already exists. Refusing to overwrite history.');
  } catch (error) {
    if (!isEnoent(error)) {
      return failure('GIT_FAILED', 'Could not check the archive path.');
    }
  }

  await mkdir(path.dirname(historyAbsolute), { recursive: true });
  const payload = options.reportUtf8.endsWith('\n') ? options.reportUtf8 : `${options.reportUtf8}\n`;
  await writeFile(path.join(cloneDir, ...latestPath.split('/')), payload, { encoding: 'utf8', flag: 'w' });
  await writeFile(historyAbsolute, payload, { encoding: 'utf8', flag: 'wx' });

  const added = git(cloneDir, ['add', '--', latestPath, historyPath]);
  if (added.status !== 0) {
    return gitFailure(added);
  }
  const staged = git(cloneDir, ['diff', '--cached', '--name-only']);
  if (staged.status !== 0) {
    return gitFailure(staged);
  }
  const stagedPaths = staged.stdout.split('\n').map(line => line.trim()).filter(Boolean).sort();
  const expected = [historyPath, latestPath].sort();
  if (stagedPaths.length !== expected.length || stagedPaths.some((entry, index) => entry !== expected[index])) {
    return failure('OWNERSHIP_VIOLATION', 'Staged paths are not exactly this agent latest and history files.');
  }
  if (stagedPaths.some(entry => !entry.startsWith(`agent-reports/${agent}/`))) {
    return failure('OWNERSHIP_VIOLATION', 'Staged path escapes the agent report directory.');
  }

  const committed = git(cloneDir, [
    '-c', `user.name=${REPORT_COMMIT_NAME}`,
    '-c', `user.email=${REPORT_COMMIT_EMAIL}`,
    'commit', '-m', `report: ${agent} ${options.taskId}`,
    '--only', '--', latestPath, historyPath,
  ]);
  if (committed.status !== 0) {
    return gitFailure(committed);
  }

  options.beforePush?.();

  if (remoteBranchExists || remoteHasBranch(cloneDir, branch)) {
    const refetched = git(cloneDir, [
      'fetch', '--quiet', 'origin',
      `refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ]);
    if (refetched.status !== 0) {
      return gitFailure(refetched);
    }
    const ancestor = git(cloneDir, ['merge-base', '--is-ancestor', `origin/${branch}`, 'HEAD']);
    if (ancestor.status !== 0) {
      return failure('REMOTE_DIVERGENCE', 'Remote report branch moved. Refusing to push.');
    }
  }

  const pushed = git(cloneDir, ['push', 'origin', `HEAD:refs/heads/${branch}`]);
  if (pushed.status !== 0) {
    return classifyPushFailure(pushed);
  }

  const sha = git(cloneDir, ['rev-parse', 'HEAD']);
  if (sha.status !== 0) {
    return gitFailure(sha);
  }
  const commit = sha.stdout.trim();
  const publicRepo = githubRepoSlug(options.remoteUrl);
  return {
    ok: true,
    agent,
    branch,
    commit,
    latestPath,
    historyPath,
    commitUrl: publicRepo ? `https://github.com/${publicRepo}/commit/${commit}` : null,
    latestUrl: publicRepo ? `https://github.com/${publicRepo}/blob/${commit}/${latestPath}` : null,
  };
}

export function githubRepoSlug(remoteUrl: string): string | null {
  const withoutUserInfo = remoteUrl.replace(/^[a-z+]+:\/\/[^/\s:@]+:[^@\s]+@/i, match => {
    const scheme = match.slice(0, match.indexOf('://'));
    return `${scheme}://`;
  });
  const https = withoutUserInfo.match(/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i);
  if (https) {
    return `${https[1]}/${https[2]}`;
  }
  const ssh = withoutUserInfo.match(/^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i);
  if (ssh) {
    return `${ssh[1]}/${ssh[2]}`;
  }
  return null;
}

function remoteHasBranch(cloneDir: string, branch: string): boolean {
  const listed = git(cloneDir, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`]);
  return listed.status === 0;
}

function classifyPushFailure(result: GitResult): PublishFailure {
  const text = `${result.stderr}\n${result.stdout}`;
  if (/permission denied|authentication failed|could not read username|403|write access|forbidden|unable to create|read-only|insufficient permission/i.test(text)) {
    return failure('WRITE_FORBIDDEN', 'Repository write permission is unavailable.');
  }
  if (/non-fast-forward|failed to push some refs|\[rejected\]/i.test(text)) {
    return failure('REMOTE_DIVERGENCE', 'Remote report branch rejected the push.');
  }
  return gitFailure(result);
}

function documentFailure(error: unknown): PublishFailure {
  if (error instanceof ReportDocumentError) {
    return failure(error.code, error.message);
  }
  return failure('REPORT_INVALID', 'Report could not be validated.');
}

function gitFailure(result: GitResult): PublishFailure {
  const message = redactUntrustedText(`${result.stderr}\n${result.stdout}`.trim()) || 'Git command failed.';
  return failure('GIT_FAILED', message);
}

function failure(code: string, message: string): PublishFailure {
  return { ok: false, code, message: redactUntrustedText(message) };
}

function git(cwd: string, args: readonly string[]): GitResult {
  const result = spawnSync('git', ['-c', 'safe.directory=*', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      agent: { type: 'string' },
      'task-id': { type: 'string' },
      file: { type: 'string' },
      remote: { type: 'string', default: 'origin' },
    },
    strict: true,
  });
  if (!values.agent || !isReportAgent(values.agent)) {
    emit(failure('AGENT_NOT_ALLOWED', 'Agent must be one of claude, codex, grok, copilot.'));
    return;
  }
  if (!values['task-id'] || !values.file) {
    emit(failure('REPORT_INVALID', 'Both --task-id and --file are required.'));
    return;
  }
  const remoteUrl = resolveRemote(values.remote);
  if (!remoteUrl) {
    emit(failure('GIT_FAILED', 'Could not resolve the git remote.'));
    return;
  }
  let bytes: Buffer;
  try {
    bytes = await readFile(values.file);
  } catch {
    emit(failure('REPORT_INVALID', 'Report file could not be read.'));
    return;
  }
  let reportUtf8: string;
  try {
    const { decodeReportUtf8 } = await import('./report-document.js');
    reportUtf8 = decodeReportUtf8(bytes);
  } catch (error) {
    emit(documentFailure(error));
    return;
  }
  const scratchDir = await mkdtemp(path.join(tmpdir(), 'jh-agent-report-'));
  try {
    const result = await publishAgentReport({
      agent: values.agent,
      taskId: values['task-id'],
      reportUtf8,
      remoteUrl,
      scratchDir,
    });
    emit(result);
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

function resolveRemote(remote: string): string | null {
  if (remote.includes('://') || remote.startsWith('git@') || path.isAbsolute(remote)) {
    return remote;
  }
  const result = git(process.cwd(), ['remote', 'get-url', remote]);
  if (result.status !== 0) {
    return null;
  }
  return result.stdout.trim();
}

function emit(result: PublishResult): void {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.ok) {
    process.exitCode = 1;
  }
}

const invokedDirectly = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main().catch(error => {
    const message = error instanceof Error ? error.message : 'Publisher failed.';
    emit(failure('GIT_FAILED', message));
  });
}
