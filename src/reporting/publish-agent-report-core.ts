import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { prepareAgentReport, type PreparedAgentReport } from './report-document.js';
import type { GitResult, GitRunner } from './trusted-git.js';
import {
  historyReportPath,
  latestReportPath,
  parseAgentReport,
  redactUntrustedText,
  ReportDocumentError,
  reportBranchName,
  type ReportAgent,
} from './report-document.js';

const REPORT_COMMIT_NAME = 'Jackhammer Agent Report';
const REPORT_COMMIT_EMAIL = 'jackhammer-agent-report@users.noreply.github.com';
const GITHUB_REPOSITORY = 'RocketDelivery2/github-copilot-jackhammer-service';

export type PublishSuccess = {
  ok: true;
  agent: ReportAgent;
  branch: string;
  commit: string;
  latestPath: string;
  historyPath: string;
  commitUrl: string | null;
  latestUrl: string | null;
  observedMainSha: string;
  currentMainSha: string | null;
  reconciliationRequired: boolean;
};

export type PublishFailure = {
  ok: false;
  code: string;
  message: string;
};

export type PublishResult = PublishSuccess | PublishFailure;

/**
 * Internal publication core. Production callers must validate the canonical GitHub
 * destination and repository ID before calling this function. Local bare remotes
 * are accepted here solely to keep deterministic tests offline.
 */
export type PublishAgentReportCoreOptions = {
  agent: ReportAgent;
  taskId: string;
  reportUtf8: string;
  remoteUrl: string;
  scratchDir: string;
  gitRunner: GitRunner;
  preparedReport?: PreparedAgentReport;
  expectedSnapshot?: PublicationSnapshot;
  revisionApproved?: boolean;
  beforePush?: () => void;
  afterFinalSnapshotCheckBeforePush?: () => void;
  beforeFetch?: () => void;
};

export type PublicationSnapshot = Readonly<{
  mainSha: string;
  reportBranchSha: string | null;
  taskAlreadyPublished: boolean;
}>;

type TreeEntry = { mode: string; type: string; object: string; name: string };

export async function publishAgentReportCore(
  options: PublishAgentReportCoreOptions,
): Promise<PublishResult> {
  const branch = reportBranchName(options.agent);
  let prepared: PreparedAgentReport;
  try {
    prepared = options.preparedReport ?? prepareAgentReport(Buffer.from(options.reportUtf8, 'utf8'), options.agent, options.taskId);
  } catch (error) {
    return documentFailure(error);
  }
  const fields = prepared.fields;
  if (fields.TASK_ID !== options.taskId) {
    return failure('REPORT_INVALID', 'TASK_ID argument does not match the report.');
  }
  if (fields.REPOSITORY !== GITHUB_REPOSITORY) {
    return failure('DESTINATION_MISMATCH', 'REPOSITORY does not match the approved publisher destination.');
  }

  const compactUtc = fields.UTC.replace(/[-:]/g, '');
  const latestPath = latestReportPath(options.agent);
  const historyPath = historyReportPath(options.agent, compactUtc, options.taskId);
  const repoDir = path.join(options.scratchDir, 'objects.git');
  const indexPath = path.join(options.scratchDir, 'publish.index');
  const payload = Buffer.from(prepared.text, 'utf8');

  try {
    await mkdir(options.scratchDir, { recursive: true });
  } catch {
    return failure('SCRATCH_FAILED', 'Could not prepare the controlled scratch directory.');
  }
  const isolatedHooksDir = path.join(options.scratchDir, 'hooks-disabled');
  try {
    await mkdir(isolatedHooksDir, { recursive: true });
  } catch {
    return failure('SCRATCH_FAILED', 'Could not prepare the isolated Git hook directory.');
  }

  const runGit = options.gitRunner;
  let result = git(runGit, options.scratchDir, ['init', '--bare', '--quiet', repoDir]);
  if (result.status !== 0) return gitFailure(result);
  result = git(runGit, repoDir, ['config', 'core.hooksPath', isolatedHooksDir]);
  if (result.status !== 0) return gitFailure(result);
  result = git(runGit, repoDir, ['remote', 'add', 'origin', options.remoteUrl]);
  if (result.status !== 0) return gitFailure(result);
  result = git(runGit, repoDir, ['config', 'remote.origin.mirror', 'false']);
  if (result.status !== 0) return gitFailure(result);
  result = git(runGit, repoDir, ['config', 'push.followTags', 'false']);
  if (result.status !== 0) return gitFailure(result);
  result = git(runGit, repoDir, ['config', 'push.recurseSubmodules', 'no']);
  if (result.status !== 0) return gitFailure(result);
  result = git(runGit, repoDir, ['config', 'commit.gpgsign', 'false']);
  if (result.status !== 0) return gitFailure(result);

  const destination = verifyEffectiveRemote(runGit, repoDir, options.remoteUrl);
  if (!destination.ok) return destination;

  const mainState = lsRemote(runGit, repoDir, 'refs/heads/main');
  if (!mainState.ok) return mainState.failure;
  if (!mainState.sha) return failure('REMOTE_MAIN_MISSING', 'Remote main branch does not exist.');
  const expectedMain = mainState.sha;

  const branchState = lsRemote(runGit, repoDir, `refs/heads/${branch}`);
  if (!branchState.ok) return branchState.failure;
  const expectedBranch = branchState.sha;
  if (options.expectedSnapshot
      && (options.expectedSnapshot.mainSha !== expectedMain
        || options.expectedSnapshot.reportBranchSha !== expectedBranch)) {
    return failure('REMOTE_STATE_CHANGED', 'Observed report branch or main changed after operator review.');
  }
  if (options.expectedSnapshot?.taskAlreadyPublished && !options.revisionApproved) {
    return failure('REVISION_APPROVAL_REQUIRED', 'Reusing TASK_ID requires explicit revision approval.');
  }
  const base = expectedBranch ?? expectedMain;

  const fetchRef = expectedBranch ? 'refs/heads/report-base' : 'refs/heads/main-base';
  const fetchSource = expectedBranch ? `refs/heads/${branch}` : 'refs/heads/main';
  options.beforeFetch?.();
  result = git(runGit, repoDir, ['fetch', '--quiet', '--no-tags', 'origin', `${fetchSource}:${fetchRef}`]);
  if (result.status !== 0) return gitFailure(result);
  const fetchedBase = git(runGit, repoDir, ['rev-parse', '--verify', fetchRef]);
  if (fetchedBase.status !== 0) return gitFailure(fetchedBase);
  if (fetchedBase.stdout.trim() !== base) {
    return failure('REMOTE_STATE_CHANGED', 'Remote base changed during fetch. Refusing to publish.');
  }

  const safeTree = inspectPublicationPaths(runGit, repoDir, base, latestPath, historyPath);
  if (!safeTree.ok) return safeTree;
  const taskAlreadyPublished = detectTaskIdInHistory(runGit, repoDir, base, options.agent, options.taskId);
  if (typeof taskAlreadyPublished !== 'boolean') return taskAlreadyPublished;
  if (options.expectedSnapshot && options.expectedSnapshot.taskAlreadyPublished !== taskAlreadyPublished) {
    return failure('REMOTE_STATE_CHANGED', 'Task revision status changed after operator review.');
  }
  const priorArchive = git(runGit, repoDir, ['log', '--full-history', '--format=%H', base, '--', historyPath]);
  if (priorArchive.status !== 0) return gitFailure(priorArchive);
  if (priorArchive.stdout.trim()) {
    return failure('HISTORY_EXISTS', 'Archive identity already exists in reachable report history.');
  }
  if (safeTree.latestExists) {
    const priorLatest = git(runGit, repoDir, ['show', `${base}:${latestPath}`]);
    if (priorLatest.status !== 0) return gitFailure(priorLatest);
    if (hasPublicationIdentity(priorLatest.stdout, options.taskId, fields.UTC)) {
      return failure('HISTORY_EXISTS', 'Publication identity already exists in the current report.');
    }
  }
  if (taskAlreadyPublished && !options.revisionApproved) {
    return failure('REVISION_APPROVAL_REQUIRED', 'Reusing TASK_ID requires explicit revision approval.');
  }

  result = git(runGit, repoDir, ['read-tree', base], undefined, { GIT_INDEX_FILE: indexPath });
  if (result.status !== 0) return gitFailure(result);
  const blob = git(runGit, repoDir, ['hash-object', '-w', '--stdin'], payload);
  if (blob.status !== 0) return gitFailure(blob);
  const blobSha = blob.stdout.trim();
  if (!/^[0-9a-f]{40,64}$/.test(blobSha)) return failure('GIT_FAILED', 'Git returned an invalid report object identity.');

  for (const target of [latestPath, historyPath]) {
    result = git(runGit, repoDir, ['update-index', '--add', '--cacheinfo', `100644,${blobSha},${target}`], undefined, {
      GIT_INDEX_FILE: indexPath,
    });
    if (result.status !== 0) return gitFailure(result);
  }
  const tree = git(runGit, repoDir, ['write-tree'], undefined, { GIT_INDEX_FILE: indexPath });
  if (tree.status !== 0) return gitFailure(tree);

  const committed = git(runGit, repoDir, [
    '-c', `user.name=${REPORT_COMMIT_NAME}`,
    '-c', `user.email=${REPORT_COMMIT_EMAIL}`,
    'commit-tree', tree.stdout.trim(), '-p', base, '-m', `report: ${options.agent} ${options.taskId}`,
  ]);
  if (committed.status !== 0) return gitFailure(committed);
  const commit = committed.stdout.trim();
  if (!/^[0-9a-f]{40,64}$/.test(commit)) return failure('GIT_FAILED', 'Git returned an invalid commit identity.');

  const exactDiff = verifyCommitDiff(runGit, repoDir, base, commit, latestPath, historyPath, payload);
  if (!exactDiff.ok) return exactDiff;

  options.beforePush?.();

  const currentMain = lsRemote(runGit, repoDir, 'refs/heads/main');
  if (!currentMain.ok) return currentMain.failure;
  if (currentMain.sha !== expectedMain) {
    return failure('REMOTE_MAIN_CHANGED', 'Remote main changed during publication. Refusing to publish.');
  }
  const currentBranch = lsRemote(runGit, repoDir, `refs/heads/${branch}`);
  if (!currentBranch.ok) return currentBranch.failure;
  if (currentBranch.sha !== expectedBranch) {
    return failure('REMOTE_DIVERGENCE', 'Remote report branch changed during publication. Refusing to publish.');
  }
  const effectiveBeforePush = verifyEffectiveRemote(runGit, repoDir, options.remoteUrl);
  if (!effectiveBeforePush.ok) return effectiveBeforePush;

  options.afterFinalSnapshotCheckBeforePush?.();

  const lease = `--force-with-lease=refs/heads/${branch}:${expectedBranch ?? ''}`;
  const pushed = git(runGit, repoDir, [
    '-c', 'remote.origin.mirror=false',
    'push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no',
    lease, 'origin', `${commit}:refs/heads/${branch}`,
  ]);
  if (pushed.status !== 0) {
    if (pushed.timedOut && pushed.terminationConfirmed === false) {
      return failure('PROCESS_TERMINATION_UNCONFIRMED', 'Git push timed out and its process tree could not be confirmed stopped. Do not retry.');
    }
    const outcome = lsRemote(runGit, repoDir, `refs/heads/${branch}`);
    if (outcome.ok && pushOutcomeIsConfirmed(outcome.sha, commit)) {
      const observedMain = lsRemote(runGit, repoDir, 'refs/heads/main');
      return publishSuccess(options.agent, branch, commit, latestPath, historyPath, expectedMain, observedMain.ok ? observedMain.sha : null);
    }
    if (outcome.ok && outcome.sha === expectedBranch && isWriteForbidden(pushed)) {
      return failure('WRITE_FORBIDDEN', 'Repository write permission is unavailable.');
    }
    return failure('PUSH_OUTCOME_UNKNOWN', 'Push did not confirm publication. The remote was checked once; do not retry automatically.');
  }

  const confirmed = lsRemote(runGit, repoDir, `refs/heads/${branch}`);
  if (!confirmed.ok || !pushOutcomeIsConfirmed(confirmed.sha, commit)) {
    return failure('PUSH_OUTCOME_UNKNOWN', 'Push returned success but the remote head could not be confirmed. Do not retry automatically.');
  }
  const observedMain = lsRemote(runGit, repoDir, 'refs/heads/main');
  return publishSuccess(options.agent, branch, commit, latestPath, historyPath, expectedMain, observedMain.ok ? observedMain.sha : null);
}

function publishSuccess(
  agent: ReportAgent,
  branch: string,
  commit: string,
  latestPath: string,
  historyPath: string,
  expectedMainSha: string,
  currentMainSha: string | null,
): PublishSuccess {
  return {
    ok: true,
    agent,
    branch,
    commit,
    latestPath,
    historyPath,
    commitUrl: `https://github.com/${GITHUB_REPOSITORY}/commit/${commit}`,
    latestUrl: `https://github.com/${GITHUB_REPOSITORY}/blob/${commit}/${latestPath}`,
    observedMainSha: expectedMainSha,
    currentMainSha,
    reconciliationRequired: currentMainSha !== expectedMainSha,
  };
}

export async function inspectAgentReportPublicationState(options: {
  agent: ReportAgent;
  taskId: string;
  utc: string;
  remoteUrl: string;
  scratchDir: string;
  gitRunner: GitRunner;
  beforeFetch?: () => void;
  afterFetchBeforeRecheck?: () => void;
}): Promise<{ ok: true; snapshot: PublicationSnapshot } | PublishFailure> {
  const branch = reportBranchName(options.agent);
  const latestPath = latestReportPath(options.agent);
  const historyPath = historyReportPath(options.agent, options.utc.replace(/[-:]/g, ''), options.taskId);
  const repoDir = path.join(options.scratchDir, 'inspect.git');
  try {
    await mkdir(options.scratchDir, { recursive: true });
  } catch {
    return failure('SCRATCH_FAILED', 'Could not prepare the controlled scratch directory.');
  }
  let result = git(options.gitRunner, options.scratchDir, ['init', '--bare', '--quiet', repoDir]);
  if (result.status !== 0) return gitFailure(result);
  result = git(options.gitRunner, repoDir, ['remote', 'add', 'origin', options.remoteUrl]);
  if (result.status !== 0) return gitFailure(result);
  const mainState = lsRemote(options.gitRunner, repoDir, 'refs/heads/main');
  if (!mainState.ok) return mainState.failure;
  if (!mainState.sha) return failure('REMOTE_MAIN_MISSING', 'Remote main branch does not exist.');
  const branchState = lsRemote(options.gitRunner, repoDir, `refs/heads/${branch}`);
  if (!branchState.ok) return branchState.failure;
  const base = branchState.sha ?? mainState.sha;
  const sourceRef = branchState.sha ? `refs/heads/${branch}` : 'refs/heads/main';
  const fetchRef = branchState.sha ? 'refs/heads/inspect-report' : 'refs/heads/inspect-main';
  options.beforeFetch?.();
  result = git(options.gitRunner, repoDir, ['fetch', '--quiet', '--no-tags', 'origin', `${sourceRef}:${fetchRef}`]);
  if (result.status !== 0) return gitFailure(result);
  const fetched = git(options.gitRunner, repoDir, ['rev-parse', '--verify', fetchRef]);
  if (fetched.status !== 0) return gitFailure(fetched);
  if (fetched.stdout.trim() !== base) {
    return failure('REMOTE_STATE_CHANGED', 'Remote changed while the operator review snapshot was prepared.');
  }
  options.afterFetchBeforeRecheck?.();
  const currentMain = lsRemote(options.gitRunner, repoDir, 'refs/heads/main');
  if (!currentMain.ok) return currentMain.failure;
  const currentBranch = lsRemote(options.gitRunner, repoDir, `refs/heads/${branch}`);
  if (!currentBranch.ok) return currentBranch.failure;
  if (currentMain.sha !== mainState.sha || currentBranch.sha !== branchState.sha) {
    return failure('REMOTE_STATE_CHANGED', 'Main or report branch moved while the operator review snapshot was prepared.');
  }
  let taskAlreadyPublished = false;
  if (branchState.sha) {
    const safeTree = inspectPublicationPaths(options.gitRunner, repoDir, base, latestPath, historyPath);
    if (!safeTree.ok) return safeTree;
    const detected = detectTaskIdInHistory(options.gitRunner, repoDir, base, options.agent, options.taskId);
    if (typeof detected !== 'boolean') return detected;
    taskAlreadyPublished = detected;
  }
  return {
    ok: true,
    snapshot: { mainSha: mainState.sha, reportBranchSha: branchState.sha, taskAlreadyPublished },
  };
}

function detectTaskIdInHistory(
  runner: GitRunner,
  repoDir: string,
  commit: string,
  agent: ReportAgent,
  taskId: string,
): boolean | PublishFailure {
  const latestPath = latestReportPath(agent);
  const latest = git(runner, repoDir, ['show', `${commit}:${latestPath}`]);
  if (latest.status === 0) {
    try {
      if (parseAgentReport(latest.stdout, agent).TASK_ID === taskId) return true;
    } catch {
      return failure('REPORT_HISTORY_INVALID', 'Current report history cannot be safely parsed.');
    }
  } else if (!/does not exist|path .* exists on disk, but not in/i.test(latest.stderr)) {
    // Missing path is normal for a first publication; other Git failures are ambiguous.
    const treeCheck = treeEntries(runner, repoDir, commit);
    if (!treeCheck.ok) return treeCheck.failure;
  }

  const historyDir = `agent-reports/${agent}/history`;
  const listing = git(runner, repoDir, ['ls-tree', '-r', '--name-only', '-z', commit, '--', historyDir]);
  if (listing.status !== 0) return gitFailure(listing);
  const suffix = `-${taskId}.md`;
  const candidates = listing.stdout.split('\0').filter(file => file.startsWith(`${historyDir}/`) && file.endsWith(suffix));
  if (candidates.length > 1000) return failure('HISTORY_SCAN_LIMIT', 'Report revision history exceeds the bounded inspection limit.');
  for (const file of candidates) {
    const content = git(runner, repoDir, ['show', `${commit}:${file}`]);
    if (content.status !== 0) return gitFailure(content);
    try {
      if (parseAgentReport(content.stdout, agent).TASK_ID === taskId) return true;
    } catch {
      return failure('REPORT_HISTORY_INVALID', 'A matching report archive cannot be safely parsed.');
    }
  }
  return false;
}

function verifyEffectiveRemote(runner: GitRunner, repoDir: string, expected: string): PublishFailure | { ok: true } {
  for (const args of [
    ['remote', 'get-url', '--all', 'origin'],
    ['remote', 'get-url', '--push', '--all', 'origin'],
  ]) {
    const result = git(runner, repoDir, args);
    if (result.status !== 0) return gitFailure(result);
    const urls = result.stdout.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    if (urls.length !== 1 || urls[0] !== expected) {
      return failure('DESTINATION_UNSAFE', 'Effective Git fetch and push destinations must match the validated destination exactly.');
    }
  }
  return { ok: true };
}

function lsRemote(runner: GitRunner, repoDir: string, ref: string): { ok: true; sha: string | null } | { ok: false; failure: PublishFailure } {
  const result = git(runner, repoDir, ['ls-remote', '--exit-code', '--refs', 'origin', ref]);
  if (result.timedOut) {
    return { ok: false, failure: failure(result.terminationConfirmed === false ? 'PROCESS_TERMINATION_UNCONFIRMED' : 'GIT_TIMEOUT',
      result.terminationConfirmed === false ? 'Git remote query timed out and process termination is unconfirmed.' : 'Git remote query exceeded its configured deadline.') };
  }
  if (result.outputOverflow) {
    return { ok: false, failure: failure('GIT_OUTPUT_LIMIT', 'Git remote query exceeded the configured output limit.') };
  }
  return interpretLsRemote(result.status, result.stdout, result.stderr, ref);
}

export function interpretLsRemote(
  status: number,
  stdout: string,
  stderr: string,
  expectedRef: string,
): { ok: true; sha: string | null } | { ok: false; failure: PublishFailure } {
  if (status === 2 && stdout.trim() === '' && stderr.trim() === '') return { ok: true, sha: null };
  if (status !== 0) {
    return { ok: false, failure: failure('REMOTE_STATE_UNKNOWN', 'Could not determine the current remote branch state.') };
  }
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length !== 1) {
    return { ok: false, failure: failure('REMOTE_STATE_UNKNOWN', 'Remote returned an ambiguous branch state.') };
  }
  const match = lines[0].match(/^((?:[0-9a-f]{40}|[0-9a-f]{64}))\s+(.+)$/);
  if (!match || match[2] !== expectedRef) {
    return { ok: false, failure: failure('REMOTE_STATE_UNKNOWN', 'Remote returned an invalid branch identity.') };
  }
  return { ok: true, sha: match[1] };
}

export function pushOutcomeIsConfirmed(observedRemoteSha: string | null, expectedCommit: string): boolean {
  // A failed push may still have updated the server ref. Only the exact current
  // head proves publication; callers must not retry an ambiguous push.
  return observedRemoteSha === expectedCommit;
}

function isWriteForbidden(result: GitResult): boolean {
  return /permission denied|authentication failed|could not read username|\b403\b|write access|forbidden|read-only|insufficient permission/i
    .test(`${result.stderr}\n${result.stdout}`);
}

function hasPublicationIdentity(document: string, taskId: string, utc: string): boolean {
  const taskIds = [...document.matchAll(/^TASK_ID: (.+)$/gm)].map(match => match[1].trim());
  const timestamps = [...document.matchAll(/^UTC: (.+)$/gm)].map(match => match[1].trim());
  return taskIds.includes(taskId) && timestamps.includes(utc);
}

function inspectPublicationPaths(
  runner: GitRunner,
  repoDir: string,
  commit: string,
  latestPath: string,
  historyPath: string,
): PublishFailure | { ok: true; latestExists: boolean } {
  const segments = latestPath.split('/');
  const root = treeEntries(runner, repoDir, commit);
  if (!root.ok) return root.failure;
  let current = root.entries;
  let treeId = commit;
  for (const segment of segments.slice(0, -1)) {
    if (!isSafeTreeComponent(segment)) return failure('UNSAFE_REMOTE_TREE', 'Remote report path contains an unsafe component.');
    const entry = current.find(item => item.name === segment);
    if (!entry) return { ok: true, latestExists: false };
    if (entry.mode !== '040000' || entry.type !== 'tree') {
      return failure('UNSAFE_REMOTE_TREE', 'Remote report path traverses a non-directory Git entry.');
    }
    treeId = entry.object;
    const nested = treeEntries(runner, repoDir, treeId);
    if (!nested.ok) return nested.failure;
    current = nested.entries;
  }

  const latestName = segments.at(-1)!;
  const latest = current.find(item => item.name === latestName);
  if (latest && (latest.mode !== '100644' || latest.type !== 'blob')) {
    return failure('UNSAFE_REMOTE_TREE', 'Existing latest report must be a regular non-executable file.');
  }

  const historySegments = historyPath.split('/');
  const historyParent = historySegments.slice(0, -1).join('/');
  const history = findPathEntry(runner, repoDir, commit, historyParent, historySegments.at(-1)!);
  if (!history.ok) return history.failure;
  if (history.entry) {
    if (history.entry.mode !== '100644' || history.entry.type !== 'blob') {
      return failure('UNSAFE_REMOTE_TREE', 'Existing archive entry is not a regular non-executable file.');
    }
    return failure('HISTORY_EXISTS', 'Archive identity already exists. Refusing to overwrite history.');
  }
  return { ok: true, latestExists: latest !== undefined };
}

function findPathEntry(
  runner: GitRunner,
  repoDir: string,
  commit: string,
  parentPath: string,
  name: string,
): { ok: true; entry?: TreeEntry } | { ok: false; failure: PublishFailure } {
  let entriesResult = treeEntries(runner, repoDir, commit);
  if (!entriesResult.ok) return entriesResult;
  let entries = entriesResult.entries;
  for (const segment of parentPath.split('/')) {
    if (!isSafeTreeComponent(segment)) return { ok: false, failure: failure('UNSAFE_REMOTE_TREE', 'Remote history path contains an unsafe component.') };
    const entry = entries.find(item => item.name === segment);
    if (!entry) return { ok: true };
    if (entry.mode !== '040000' || entry.type !== 'tree') {
      return { ok: false, failure: failure('UNSAFE_REMOTE_TREE', 'Remote history path traverses a non-directory Git entry.') };
    }
    entriesResult = treeEntries(runner, repoDir, entry.object);
    if (!entriesResult.ok) return entriesResult;
    entries = entriesResult.entries;
  }
  if (!isSafeTreeComponent(name)) return { ok: false, failure: failure('UNSAFE_REMOTE_TREE', 'Remote history filename is unsafe.') };
  return { ok: true, entry: entries.find(item => item.name === name) };
}

function treeEntries(runner: GitRunner, repoDir: string, tree: string): { ok: true; entries: TreeEntry[] } | { ok: false; failure: PublishFailure } {
  const result = git(runner, repoDir, ['ls-tree', '-z', tree]);
  if (result.status !== 0) {
    if (result.timedOut || result.outputOverflow) return { ok: false, failure: gitFailure(result) };
    return { ok: false, failure: failure('UNSAFE_REMOTE_TREE', 'Could not safely inspect the remote Git tree.') };
  }
  const entries: TreeEntry[] = [];
  for (const record of result.stdout.split('\0').filter(Boolean)) {
    const match = record.match(/^([0-7]{6}) ([a-z]+) ([0-9a-f]{40,64})\t([\s\S]+)$/);
    if (!match) return { ok: false, failure: failure('UNSAFE_REMOTE_TREE', 'Remote Git tree contains an invalid entry.') };
    entries.push({ mode: match[1], type: match[2], object: match[3], name: match[4] });
  }
  if (entries.some(entry => !isSafeTreeComponent(entry.name))) {
    return { ok: false, failure: failure('UNSAFE_REMOTE_TREE', 'Remote Git tree contains an unsafe path component.') };
  }
  return { ok: true, entries };
}

function verifyCommitDiff(
  runner: GitRunner,
  repoDir: string,
  base: string,
  commit: string,
  latestPath: string,
  historyPath: string,
  approvedPayload: Buffer,
): PublishFailure | { ok: true } {
  const changed = git(runner, repoDir, ['diff-tree', '--no-commit-id', '--no-renames', '--name-only', '-r', '-z', base, commit]);
  if (changed.status !== 0) return gitFailure(changed);
  const paths = changed.stdout.split('\0').filter(Boolean).sort();
  if (paths.length !== 2 || paths[0] !== [latestPath, historyPath].sort()[0] || paths[1] !== [latestPath, historyPath].sort()[1]) {
    return failure('OWNERSHIP_VIOLATION', 'Commit changes are not exactly the expected latest and history report files.');
  }
  for (const target of [latestPath, historyPath]) {
    const entries = git(runner, repoDir, ['ls-tree', '-z', commit, '--', target]);
    if (entries.status !== 0) return gitFailure(entries);
    const parsed = entries.stdout.split('\0').filter(Boolean);
    if (parsed.length !== 1 || !/^100644 blob [0-9a-f]{40,64}\t/.test(parsed[0])) {
      return failure('OWNERSHIP_VIOLATION', 'Committed report files must be regular non-executable blobs.');
    }
    const blobSha = parsed[0].match(/^100644 blob ([0-9a-f]{40,64})\t/)?.[1];
    if (!blobSha) return failure('OWNERSHIP_VIOLATION', 'Committed report blob identity is invalid.');
    const content = git(runner, repoDir, ['cat-file', 'blob', blobSha]);
    if (content.status !== 0 || !Buffer.from(content.stdout, 'utf8').equals(approvedPayload)) {
      return failure('APPROVED_PAYLOAD_MISMATCH', 'Committed report blob does not match the operator-reviewed payload.');
    }
  }
  return { ok: true };
}

function isSafeTreeComponent(value: string): boolean {
  return value !== '' && value !== '.' && value !== '..' && !value.includes('/') && !value.includes('\\') && !value.includes('\0');
}

function documentFailure(error: unknown): PublishFailure {
  if (error instanceof ReportDocumentError) return failure(error.code, error.message);
  return failure('REPORT_INVALID', 'Report could not be validated.');
}

function gitFailure(result: GitResult): PublishFailure {
  if (result.timedOut) {
    return failure(result.terminationConfirmed === false ? 'PROCESS_TERMINATION_UNCONFIRMED' : 'GIT_TIMEOUT',
      result.terminationConfirmed === false
        ? 'Git operation timed out and its process tree could not be confirmed stopped.'
        : 'Git operation exceeded its configured deadline.');
  }
  if (result.outputOverflow) return failure('GIT_OUTPUT_LIMIT', 'Git output exceeded the configured limit.');
  return failure('GIT_FAILED', `Git command failed with status ${result.status}; raw output was suppressed to protect credentials.`);
}

function failure(code: string, message: string): PublishFailure {
  return { ok: false, code, message: redactUntrustedText(message) };
}

function git(
  runner: GitRunner,
  cwd: string,
  args: readonly string[],
  input?: Buffer,
  extraEnv: Record<string, string> = {},
): GitResult {
  return runner(cwd, args, input, extraEnv);
}
