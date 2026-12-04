import { createHash, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { Ignore } from 'ignore';
import { simpleGit, type SimpleGit } from 'simple-git';
import type { RepoSnapshot, RepoFile, RepoSnapshotOmissionReason } from './types.js';
import type { AppConfig } from './config.js';
import {
  assertSafeOutboundText,
  decodeRepositoryText,
  derivePackageHints,
  isExcludedOutboundPath,
  MAX_GITIGNORE_BYTES,
  MAX_GITIGNORE_TOTAL_BYTES,
  MAX_REPOSITORY_ENTRIES,
  MAX_REPOSITORY_PATH_BYTES,
  MAX_REPOSITORY_PATH_DEPTH,
  MAX_REPOSITORY_TEXT_FILE_BYTES,
  MAX_REPOSITORY_TEXT_FILES,
  MAX_REPOSITORY_CONTEXT_BYTES,
  MAX_RECENT_CHANGES_BYTES,
  OutboundContentError,
} from './outbound-content.js';

const require = createRequire(import.meta.url);
const ignoreFactory = require('ignore') as () => Ignore;
let configPromise: Promise<AppConfig> | undefined;
const DISABLED_GIT_HOOKS_PATH = path.join(os.tmpdir(), `jackhammer-no-hooks-${randomUUID()}`);
const SAFE_GIT_COMMAND_CONFIG = [
  '-c',
  'credential.helper=',
  '-c',
  'credential.interactive=never',
  '-c',
  'core.askPass=',
  '-c',
  `core.hooksPath=${DISABLED_GIT_HOOKS_PATH}`,
  '-c',
  'protocol.ext.allow=never',
  '-c',
  'protocol.file.allow=never',
  '-c',
  'protocol.ssh.allow=never',
  '-c',
  'core.sshCommand=',
  '-c',
  'http.extraHeader=',
  '-c',
  'http.proxy=',
  '-c',
  'http.sslCert=',
  '-c',
  'http.sslKey=',
];

async function getConfig(): Promise<AppConfig> {
  configPromise ??= import('./config.js').then(module => module.config);
  return configPromise;
}

function isWithinPath(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative)
    && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

export function createGitChildEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...SAFE_GIT_ENVIRONMENT };
  const inheritedKeys = process.platform === 'win32'
    ? ['SystemRoot', 'TEMP', 'TMP']
    : ['TMPDIR'];
  for (const key of inheritedKeys) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export async function resolveTrustedGitExecutable(
  workDir: string,
  explicitPath: string,
): Promise<string> {
  const canonicalRoot = await fs.realpath(workDir);
  if (!path.isAbsolute(explicitPath) || isWithinPath(canonicalRoot, path.resolve(explicitPath))) {
    throw new OutboundContentError('trusted Git executable must be an absolute path outside the repository');
  }
  let executablePath: string;
  try {
    executablePath = await fs.realpath(explicitPath);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error
      && ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(String(error.code))) {
      throw new OutboundContentError('trusted absolute Git executable is unavailable');
    }
    throw error;
  }
  if (isWithinPath(canonicalRoot, executablePath)) {
    throw new OutboundContentError('trusted Git executable must be outside the repository');
  }
  const stat = await fs.stat(executablePath);
  if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o111) === 0)) {
    throw new OutboundContentError('trusted absolute Git executable is unavailable');
  }
  return executablePath;
}

export async function createTrustedGit(workDir: string): Promise<SimpleGit> {
  const config = await getConfig();
  const executable = await resolveTrustedGitExecutable(workDir, config.GIT_EXECUTABLE_PATH);
  const git = simpleGit({
    baseDir: workDir,
    binary: executable,
    unsafe: {
      allowUnsafeAskPass: true,
      allowUnsafeCustomBinary: true,
      allowUnsafeCredentialHelper: true,
      allowUnsafeHooksPath: true,
      allowUnsafeProtocolOverride: true,
      allowUnsafeSshCommand: true,
      allowUnsafeConfigPaths: true,
      allowUnsafePager: true,
    },
    allowEnvironment: SAFE_GIT_ENVIRONMENT_KEYS,
    config: SAFE_GIT_COMMAND_CONFIG.filter((_, index) => index % 2 === 1),
    timeout: { block: GIT_OBJECT_READ_TIMEOUT_MS },
  });
  git.env(createGitChildEnvironment());
  return git;
}

export class TrustedGitCommandError extends Error {
  constructor(message: string, readonly code: number) {
    super(message);
    this.name = 'TrustedGitCommandError';
  }
}

export type GitExecutableIdentity = {
  name: string;
  sizeBytes: number;
  sha256: string;
};

export type GitSha1BackendEvidence = {
  executable: GitExecutableIdentity;
  version: string;
  buildOptions: string[];
  sha1Backend: 'SHA1_DC';
};

export type GitSha1BackendPorts = {
  identifyExecutable: () => Promise<GitExecutableIdentity>;
  getBuildOptions: () => Promise<string>;
};

async function qualifyGitSha1Backend(
  format: GitObjectFormat,
  qualify: () => Promise<GitSha1BackendEvidence>,
): Promise<GitSha1BackendEvidence | undefined> {
  return format === 'sha1' ? qualify() : undefined;
}

export async function runAfterGitSha1BackendQualification<T>(
  format: GitObjectFormat,
  qualify: () => Promise<GitSha1BackendEvidence>,
  continueOperation: (evidence?: GitSha1BackendEvidence) => Promise<T>,
): Promise<T> {
  const evidence = await qualifyGitSha1Backend(format, qualify);
  return continueOperation(evidence);
}

const MAX_GIT_EXECUTABLE_BYTES = 256 * 1024 * 1024;

export function assertGitReaderVersion(versionText: string): void {
  // The Git-native hash-object check is separate; this gate only enables storage-format detection.
  const match = /^git version (\d+)\.(\d+)\.(\d+)(?:[.-].*| \([^)]+\))?$/.exec(versionText.trim());
  if (!match) {
    throw new OutboundContentError('Git version is unrecognized; object provenance policy cannot be verified');
  }
  const [, majorText, minorText, patchText] = match;
  const version = [Number(majorText), Number(minorText), Number(patchText)];
  const supported = version[0] > 2
    || (version[0] === 2 && (version[1] > 29 || (version[1] === 29 && version[2] >= 0)));
  if (!supported) {
    throw new OutboundContentError(
      'Git >= 2.29.0 is required for storage object format detection',
    );
  }
}

function assertGitSha1QualificationVersion(versionText: string): void {
  assertGitReaderVersion(versionText);
  const match = /^git version (\d+)\.(\d+)\.(\d+)(?:[.-].*| \([^)]+\))?$/.exec(versionText.trim());
  if (!match) {
    throw new OutboundContentError('Git version is unrecognized; SHA-1 backend qualification cannot be verified');
  }
  const [, majorText, minorText] = match;
  const major = Number(majorText);
  const minor = Number(minorText);
  if (major < 2 || (major === 2 && minor < 50)) {
    throw new OutboundContentError(
      'Git >= 2.50.0 is required for SHA-1 backend qualification',
    );
  }
}

export function parseGitSha1BackendSelfReport(
  expectedVersion: string,
  output: string,
): Pick<GitSha1BackendEvidence, 'version' | 'buildOptions' | 'sha1Backend'> {
  const lines = output.trim().split(/\r?\n/).map(line => line.trim());
  const versionLines = lines.filter(line => /^git version\b/i.test(line));
  if (lines.length === 0 || lines[0] !== expectedVersion || versionLines.length !== 1) {
    throw new OutboundContentError('Git SHA-1 backend self-report is missing or conflicting');
  }
  assertGitSha1QualificationVersion(lines[0]);
  const backendLines = lines.filter(line => /^SHA-1\s*:/i.test(line));
  if (backendLines.length === 0) {
    throw new OutboundContentError('Git SHA-1 backend self-report is missing');
  }
  if (backendLines.length !== 1) {
    throw new OutboundContentError('Git SHA-1 backend self-report is conflicting');
  }
  const backendMatch = /^SHA-1:\s*(\S+)$/.exec(backendLines[0]);
  if (backendMatch?.[1] !== 'SHA1_DC') {
    throw new OutboundContentError('Git SHA-1 backend self-report is unknown');
  }
  if (lines.length > 64 || lines.some(line => line.length > 512 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(line))) {
    throw new OutboundContentError('Git build-options evidence is malformed');
  }
  const buildOptions = lines.map(line => {
    const pathField = /^([a-z-]*(?:path|prefix))\s*:/i.exec(line);
    return pathField ? `${pathField[1]}: <redacted>` : line;
  });
  return {
    version: lines[0],
    buildOptions,
    sha1Backend: 'SHA1_DC',
  };
}

/**
 * Requires an exact native Git SHA-1 backend self-report. This is a conservative
 * runtime gate, not independent provenance or collision proof.
 */
export async function verifyGitSha1Backend(
  expectedVersion: string,
  ports: GitSha1BackendPorts,
): Promise<GitSha1BackendEvidence> {
  assertGitSha1QualificationVersion(expectedVersion);
  const executable = await ports.identifyExecutable();
  if (!executable.name || path.basename(executable.name) !== executable.name
    || !Number.isSafeInteger(executable.sizeBytes) || executable.sizeBytes <= 0
    || !/^[0-9a-f]{64}$/i.test(executable.sha256)) {
    throw new OutboundContentError('trusted Git executable identity is unavailable');
  }
  let reportOutput: string;
  try {
    reportOutput = await ports.getBuildOptions();
  } catch {
    throw new OutboundContentError('Git SHA-1 backend self-report is unavailable');
  }
  const selfReport = parseGitSha1BackendSelfReport(expectedVersion, reportOutput);
  return {
    executable,
    ...selfReport,
  };
}

async function identifyTrustedGitExecutable(executablePath: string): Promise<GitExecutableIdentity> {
  const handle = await fs.open(executablePath, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size <= 0 || before.size > MAX_GIT_EXECUTABLE_BYTES) {
      throw new OutboundContentError('trusted Git executable identity is unavailable');
    }
    const digest = createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    let offset = 0;
    while (offset < before.size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      if (bytesRead <= 0) {
        throw new OutboundContentError('trusted Git executable changed during identity collection');
      }
      digest.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new OutboundContentError('trusted Git executable changed during identity collection');
    }
    return {
      name: path.basename(executablePath),
      sizeBytes: before.size,
      sha256: digest.digest('hex'),
    };
  } finally {
    await handle.close();
  }
}

async function getGitExecutableVersion(
  workDir: string,
  executable: string,
  timeoutMs: number,
): Promise<string> {
  const version = (await execGit(workDir, executable, ['--version'], 256, timeoutMs))
    .toString('ascii').trim();
  assertGitReaderVersion(version);
  return version;
}

async function assertGitExecutableVersion(
  workDir: string,
  executable: string,
  timeoutMs: number,
): Promise<void> {
  await getGitExecutableVersion(workDir, executable, timeoutMs);
}

const PROCESS_TREE_TERMINATION_TIMEOUT_MS = 5_000;

type GitNativeHashBudget = {
  remainingObjects: number;
  deadline: number;
};

function waitForProcessExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    const onExit = (): void => {
      clearTimeout(timeout);
      resolve(true);
    };
    const timeout = setTimeout(() => {
      child.removeListener('exit', onExit);
      resolve(false);
    }, timeoutMs);
    child.once('exit', onExit);
  });
}

async function terminateWindowsProcessTree(pid: number): Promise<void> {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!systemRoot || !path.win32.isAbsolute(systemRoot)) {
    throw new OutboundContentError('Windows process-tree termination is unavailable');
  }
  const taskkillPath = path.win32.join(systemRoot, 'System32', 'taskkill.exe');
  const canonicalTaskkillPath = await fs.realpath(taskkillPath);
  if (!isWithinPath(path.win32.resolve(systemRoot), path.win32.resolve(canonicalTaskkillPath))) {
    throw new OutboundContentError('Windows process-tree utility path is invalid');
  }

  await new Promise<void>((resolve, reject) => {
    const killer = spawn(
      canonicalTaskkillPath,
      ['/PID', String(pid), '/T', '/F'],
      {
        env: {
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
          ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
        },
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    const timeout = setTimeout(() => {
      killer.kill();
      reject(new OutboundContentError('Windows process-tree termination timed out'));
    }, PROCESS_TREE_TERMINATION_TIMEOUT_MS);
    killer.once('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
    killer.once('close', code => {
      clearTimeout(timeout);
      if (code === 0) resolve();
      else reject(new OutboundContentError('Windows process-tree termination failed'));
    });
  });
}

export async function terminateProcessTree(
  child: ChildProcess,
  processGroup = process.platform !== 'win32',
): Promise<void> {
  if (child.pid === undefined) {
    child.kill('SIGKILL');
    return;
  }
  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      await terminateWindowsProcessTree(child.pid);
    } catch (error) {
      if (await waitForProcessExit(child, 250)) return;
      throw error;
    }
    return;
  }
  try {
    process.kill(processGroup ? -child.pid : child.pid, 'SIGKILL');
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH') return;
    throw error;
  }
}

async function runGitProcess(
  workDir: string,
  executable: string,
  args: string[],
  input: string | Buffer | undefined,
  maximumOutputBytes: number,
  timeoutMs: number,
  failureReason: string,
): Promise<Buffer> {
  const child = spawn(executable, args, {
    cwd: workDir,
    env: createGitChildEnvironment(),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  const chunks: Buffer[] = [];
  let outputBytes = 0;
  let outputExceeded = false;
  let timedOut = false;
  let inputError: NodeJS.ErrnoException | undefined;
  let termination: Promise<void> | undefined;
  let terminationFailed = false;
  const requestTermination = (): void => {
    termination ??= terminateProcessTree(child).catch(() => {
      terminationFailed = true;
      child.kill('SIGKILL');
    });
  };

  const result = new Promise<Buffer>((resolve, reject) => {
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      action();
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      requestTermination();
    }, timeoutMs);

    child.once('error', error => finish(() => reject(error)));
    child.stdout.on('data', (chunk: Buffer | string) => {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (outputBytes + data.length > maximumOutputBytes) {
        outputExceeded = true;
        requestTermination();
        return;
      }
      outputBytes += data.length;
      chunks.push(data);
    });
    child.stderr.on('data', () => {});
    child.stdin.on('error', error => {
      inputError = error;
    });
    child.once('close', code => {
      void (async () => {
        if (termination) await termination;
        finish(() => {
          if (terminationFailed) {
            reject(new OutboundContentError('trusted Git process-tree termination failed'));
          } else if (outputExceeded) {
            reject(new OutboundContentError('trusted Git output exceeds its byte limit'));
          } else if (timedOut) {
            reject(new OutboundContentError('trusted Git command timed out'));
          } else if (inputError && inputError.code !== 'EPIPE') {
            reject(inputError);
          } else if (code !== 0) {
            reject(new TrustedGitCommandError(failureReason, code ?? -1));
          } else {
            resolve(Buffer.concat(chunks, outputBytes));
          }
        });
      })().catch(error => finish(() => reject(error)));
    });
    if (input === undefined) child.stdin.end();
    else if (Buffer.isBuffer(input)) child.stdin.end(input);
    else child.stdin.end(input, 'ascii');
  });
  return result;
}

async function execGit(
  workDir: string,
  executable: string,
  args: string[],
  maxBuffer: number,
  timeoutMs: number,
): Promise<Buffer> {
  return runGitProcess(
    workDir,
    executable,
    [...SAFE_GIT_COMMAND_CONFIG, '--no-replace-objects', '--no-pager', ...args],
    undefined,
    maxBuffer,
    timeoutMs,
    'trusted Git command failed',
  );
}

export async function runTrustedGitCommand(
  workDir: string,
  args: string[],
  maximumOutputBytes = 64_000,
  timeoutMs = GIT_OBJECT_READ_TIMEOUT_MS,
): Promise<Buffer> {
  const config = await getConfig();
  const executable = await resolveTrustedGitExecutable(workDir, config.GIT_EXECUTABLE_PATH);
  await assertGitExecutableVersion(workDir, executable, timeoutMs);
  await assertRepositoryObjectStoreIsLocal(workDir, executable, timeoutMs);
  return execGit(workDir, executable, args, maximumOutputBytes, timeoutMs);
}

const DEFAULT_IGNORES = [
  'node_modules', 'dist', 'build', '.next', '.turbo', 'coverage',
  '*.png', '*.jpg', '*.jpeg', '*.gif', '*.webp', '*.ico', '*.pdf', '*.zip', '*.gz', '*.tar',
  '*.lock', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml',
  '.DS_Store', '.cache', '.vercel', '.netlify'
];

const TEXT_EXTENSIONS = /\.(ts|tsx|js|jsx|json|md|yml|yaml|css|scss|html|txt|sql|py|rb|go|rs|java|kt|swift|php|cs|c|cpp|h|env\.example)$/i;
const SPECIAL_TEXT_NAMES = new Set(['Dockerfile', 'Procfile', 'Makefile']);

type IgnoreRule = { base: string; matcher: Ignore };
type GitTreeEntry = {
  path: string;
  mode: string;
  type: string;
  objectId: string;
  bytes: number | undefined;
};
type GitObjectFormat = 'sha1' | 'sha256';
type GitObject = {
  objectId: string;
  type: 'blob' | 'tree' | 'commit' | 'tag';
  content: Buffer;
};
type GitObjectRequest = {
  objectId: string;
  expectedType?: GitObject['type'];
  expectedBytes?: number;
  maximumBytes: number;
};
export type SnapshotRepoOptions = {
  gitExecutable?: string;
  timeoutMs?: number;
  afterCommitSelected?: (commitSha: string) => void | Promise<void>;
  onGitBackendEvidence?: (evidence: GitSha1BackendEvidence) => void;
};
type CommitTreeDirectory = {
  directories: Map<string, CommitTreeDirectory>;
  files: Map<string, GitTreeEntry>;
};
type CommitTreeTraversalItem = {
  directory: CommitTreeDirectory;
  relativeDirectory: string;
  inheritedRules: readonly IgnoreRule[];
};
type CommitTreeObjectTraversalItem = {
  objectId: string;
  directory: CommitTreeDirectory;
  relativeDirectory: string;
};

const MAX_REPOSITORY_TREE_MANIFEST_BYTES =
  MAX_REPOSITORY_ENTRIES * (MAX_REPOSITORY_PATH_BYTES + 96);
const MAX_GIT_COMMIT_OBJECT_BYTES = 1_000_000;
const GIT_OBJECT_READ_TIMEOUT_MS = 30_000;
const MAX_GIT_NATIVE_HASH_OBJECTS = 256;
const MAX_GIT_NATIVE_HASH_DURATION_MS = 30_000;
const GIT_NATIVE_HASH_CONCURRENCY = 4;
function createGitNativeHashBudget(): GitNativeHashBudget {
  return {
    remainingObjects: MAX_GIT_NATIVE_HASH_OBJECTS,
    deadline: Date.now() + MAX_GIT_NATIVE_HASH_DURATION_MS,
  };
}

const SAFE_GIT_ENVIRONMENT = {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_NO_LAZY_FETCH: '1',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_PAGER: 'cat',
  PAGER: 'cat',
};
const SAFE_GIT_ENVIRONMENT_KEYS = Object.keys(SAFE_GIT_ENVIRONMENT);

function isHardExcludedPath(relativePath: string): boolean {
  return isExcludedOutboundPath(relativePath);
}

function validatePath(relativePath: string): void {
  if (!relativePath || relativePath.includes('\\')
    || Buffer.byteLength(relativePath, 'utf8') > MAX_REPOSITORY_PATH_BYTES) {
    throw new OutboundContentError('ambiguous repository path identity');
  }
  const components = relativePath.split('/');
  if (components.length > MAX_REPOSITORY_PATH_DEPTH
    || components.some(component => !component || component === '.' || component === '..'
      || component !== component.normalize('NFC')
      || /[. ]$/.test(component)
      || /[<>:"|?*\u0000-\u001f]/.test(component)
      || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(component))) {
    throw new OutboundContentError('ambiguous repository path identity');
  }
}

export async function ensureRepo(workDir: string): Promise<SimpleGit> {
  const config = await getConfig();
  const absoluteWorkDir = path.resolve(workDir);
  await fs.mkdir(absoluteWorkDir, { recursive: true });
  const executable = await resolveTrustedGitExecutable(absoluteWorkDir, config.GIT_EXECUTABLE_PATH);
  const version = await getGitExecutableVersion(os.tmpdir(), executable, GIT_OBJECT_READ_TIMEOUT_MS);
  let repositoryExists = true;
  try {
    await fs.lstat(path.join(absoluteWorkDir, '.git'));
  } catch (error) {
    if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOENT') {
      throw error;
    }
    repositoryExists = false;
  }
  if (!repositoryExists) {
    // The remote object format is unknown until clone completes; SHA-256 fresh clones remain supported.
    await execGit(os.tmpdir(), executable, [
      'clone',
      '--depth=1',
      '--branch',
      config.BASE_BRANCH,
      '--no-checkout',
      config.REPO_URL,
      absoluteWorkDir,
    ], 1_000_000, GIT_OBJECT_READ_TIMEOUT_MS);
  }
  await assertRepositoryObjectStoreIsLocal(absoluteWorkDir, executable, GIT_OBJECT_READ_TIMEOUT_MS);
  const format = await getRepositoryObjectFormat(
    absoluteWorkDir,
    executable,
    GIT_OBJECT_READ_TIMEOUT_MS,
  );
  return runAfterGitSha1BackendQualification(
    format,
    () => collectGitSha1BackendEvidence(
      absoluteWorkDir,
      executable,
      version,
      GIT_OBJECT_READ_TIMEOUT_MS,
    ),
    async () => {
      const branchRef = `refs/remotes/jackhammer/${config.BASE_BRANCH}`;
      await execGit(absoluteWorkDir, executable, ['check-ref-format', `refs/heads/${config.BASE_BRANCH}`], 4_096, GIT_OBJECT_READ_TIMEOUT_MS);
      await execGit(absoluteWorkDir, executable, [
        'fetch',
        '--no-tags',
        '--depth=1',
        config.REPO_URL,
        `+refs/heads/${config.BASE_BRANCH}:${branchRef}`,
      ], 64_000, GIT_OBJECT_READ_TIMEOUT_MS);
      const commitSha = (await execGit(
        absoluteWorkDir,
        executable,
        ['rev-parse', '--verify', branchRef],
        256,
        GIT_OBJECT_READ_TIMEOUT_MS,
      )).toString('ascii').trim();
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(commitSha)) {
        throw new OutboundContentError('required repository source identity is missing or unreadable');
      }
      await execGit(absoluteWorkDir, executable, ['update-ref', `refs/heads/${config.BASE_BRANCH}`, commitSha], 4_096, GIT_OBJECT_READ_TIMEOUT_MS);
      await execGit(absoluteWorkDir, executable, ['symbolic-ref', 'HEAD', `refs/heads/${config.BASE_BRANCH}`], 4_096, GIT_OBJECT_READ_TIMEOUT_MS);
      return createTrustedGit(absoluteWorkDir);
    },
  );
}

function isIgnored(relativePath: string, rules: readonly IgnoreRule[]): boolean {
  return rules.some(({ base, matcher }) => {
    const scopedPath = base ? path.posix.relative(base, relativePath) : relativePath;
    return scopedPath !== '..'
      && !scopedPath.startsWith('../')
      && (matcher.ignores(scopedPath) || matcher.ignores(`${scopedPath}/`));
  });
}

function isTextPath(file: string): boolean {
  return TEXT_EXTENSIONS.test(file) || SPECIAL_TEXT_NAMES.has(path.posix.basename(file));
}

async function runGitWithInput(
  workDir: string,
  executable: string,
  args: string[],
  input: string | Buffer,
  maximumOutputBytes: number,
  timeoutMs: number,
  failureReason: string,
): Promise<Buffer> {
  return runGitProcess(
    workDir,
    executable,
    [...SAFE_GIT_COMMAND_CONFIG, '--no-replace-objects', '--no-pager', ...args],
    input,
    maximumOutputBytes,
    timeoutMs,
    failureReason,
  );
}

function objectIdPattern(format: GitObjectFormat): RegExp {
  return format === 'sha1' ? /^[0-9a-f]{40}$/ : /^[0-9a-f]{64}$/;
}

export function verifyGitObjectContent(
  objectId: string,
  type: GitObject['type'],
  content: Buffer,
  format: GitObjectFormat,
): Buffer {
  if (!objectIdPattern(format).test(objectId)) {
    throw new OutboundContentError('selected Git object identifier is malformed');
  }
  const actualObjectId = createHash(format)
    .update(`${type} ${content.length}\0`, 'ascii')
    .update(content)
    .digest('hex');
  if (actualObjectId !== objectId) {
    throw new OutboundContentError('selected Git object identity is invalid');
  }
  return content;
}

export async function verifyGitObjectContentWithGit(
  workDir: string,
  executable: string,
  objectId: string,
  type: GitObject['type'],
  content: Buffer,
  format: GitObjectFormat,
  timeoutMs: number,
): Promise<void> {
  return verifyGitObjectContentWithHashObject(objectId, type, content, format, async () => {
    const output = await runGitWithInput(
      workDir,
      executable,
      ['hash-object', '-t', type, '--stdin'],
      content,
      128,
      timeoutMs,
      'Git-native object identity validation failed',
    );
    return output.toString('ascii').trim();
  });
}

export async function verifyGitObjectContentWithHashObject(
  objectId: string,
  type: GitObject['type'],
  content: Buffer,
  format: GitObjectFormat,
  hashObject: () => Promise<string>,
): Promise<void> {
  let nativeObjectId: string;
  try {
    nativeObjectId = await hashObject();
  } catch (error) {
    if (error instanceof TrustedGitCommandError) {
      throw new OutboundContentError('Git-native object integrity verification failed');
    }
    throw error;
  }
  if (!objectIdPattern(format).test(nativeObjectId) || nativeObjectId !== objectId) {
    throw new OutboundContentError('Git-native object identity is invalid');
  }
}

async function verifyGitObjectsWithGit(
  workDir: string,
  executable: string,
  objects: readonly GitObject[],
  format: GitObjectFormat,
  timeoutMs: number,
  budget: GitNativeHashBudget,
): Promise<void> {
  if (objects.length > budget.remainingObjects) {
    throw new OutboundContentError('native Git object verification count limit exceeded');
  }
  budget.remainingObjects -= objects.length;
  for (let offset = 0; offset < objects.length; offset += GIT_NATIVE_HASH_CONCURRENCY) {
    const remainingDurationMs = budget.deadline - Date.now();
    if (remainingDurationMs <= 0) {
      throw new OutboundContentError('native Git object verification time limit exceeded');
    }
    const batch = objects.slice(offset, offset + GIT_NATIVE_HASH_CONCURRENCY);
    const batchTimeoutMs = Math.max(1, Math.min(timeoutMs, remainingDurationMs));
    const results = await Promise.allSettled(batch.map(object => verifyGitObjectContentWithGit(
      workDir,
      executable,
      object.objectId,
      object.type,
      object.content,
      format,
      batchTimeoutMs,
    )));
    const failure = results.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  }
}

async function readGitObjectsBatch(
  workDir: string,
  executable: string,
  format: GitObjectFormat,
  requests: readonly GitObjectRequest[],
  maximumOutputBytes: number,
  timeoutMs: number,
  label: string,
  hashBudget: GitNativeHashBudget,
): Promise<GitObject[]> {
  if (requests.length === 0) return [];
  const input = `${requests.map(request => request.objectId).join('\n')}\n`;
  const output = await runGitWithInput(
    workDir,
    executable,
    ['cat-file', '--batch'],
    input,
    maximumOutputBytes,
    timeoutMs,
    `${label} is unreadable`,
  );
  const idLength = format === 'sha1' ? 40 : 64;
  const headerPattern = new RegExp(`^([0-9a-f]{${idLength}}) (blob|tree|commit|tag) (\\d+)$`);
  const objects: GitObject[] = [];
  let cursor = 0;

  for (const request of requests) {
    const headerEnd = output.indexOf(10, cursor);
    if (headerEnd < 0) {
      throw new OutboundContentError(`${label} response is malformed`);
    }
    const header = output.subarray(cursor, headerEnd).toString('ascii');
    const match = headerPattern.exec(header);
    if (!match || match[1] !== request.objectId
      || (request.expectedType && match[2] !== request.expectedType)) {
      throw new OutboundContentError(`${label} identity or type is invalid`);
    }
    const size = Number(match[3]);
    if (!Number.isSafeInteger(size) || size < 0 || size > request.maximumBytes
      || (request.expectedBytes !== undefined && size !== request.expectedBytes)) {
      throw new OutboundContentError(`${label} content length is invalid`);
    }
    const contentStart = headerEnd + 1;
    const contentEnd = contentStart + size;
    if (contentEnd >= output.length || output[contentEnd] !== 10) {
      throw new OutboundContentError(`${label} content framing is invalid`);
    }
    const content = Buffer.from(output.subarray(contentStart, contentEnd));
    verifyGitObjectContent(request.objectId, match[2] as GitObject['type'], content, format);
    objects.push({
      objectId: request.objectId,
      type: match[2] as GitObject['type'],
      content,
    });
    cursor = contentEnd + 1;
  }
  if (cursor !== output.length) {
    throw new OutboundContentError(`${label} response has trailing bytes`);
  }
  await verifyGitObjectsWithGit(workDir, executable, objects, format, timeoutMs, hashBudget);
  return objects;
}

async function readGitObjectSizesBatch(
  workDir: string,
  executable: string,
  format: GitObjectFormat,
  entries: readonly GitTreeEntry[],
  timeoutMs: number,
): Promise<void> {
  if (entries.length === 0) return;
  const idLength = format === 'sha1' ? 40 : 64;
  const output = await runGitWithInput(
    workDir,
    executable,
    ['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'],
    `${entries.map(entry => entry.objectId).join('\n')}\n`,
    entries.length * (idLength + 32),
    timeoutMs,
    'repository object metadata is unreadable',
  );
  const lines = output.toString('ascii').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  if (lines.length !== entries.length) {
    throw new OutboundContentError('repository object metadata is malformed');
  }
  const pattern = new RegExp(`^([0-9a-f]{${idLength}}) (blob|tree|commit|tag) (\\d+)$`);
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const match = pattern.exec(lines[index]);
    if (!match || match[1] !== entry.objectId || match[2] !== 'blob') {
      throw new OutboundContentError('repository blob metadata identity is invalid');
    }
    const size = Number(match[3]);
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new OutboundContentError('repository file size identity is ambiguous');
    }
    entry.bytes = size;
  }
}

function parseCommitTreeObject(content: Buffer, format: GitObjectFormat): string {
  const headerEnd = content.indexOf(Buffer.from('\n\n'));
  if (headerEnd < 0) {
    throw new OutboundContentError('selected commit object is malformed');
  }
  const headers = content.subarray(0, headerEnd).toString('ascii').split('\n');
  const treeHeaders = headers.filter(header => header.startsWith('tree '));
  const match = /^tree ([0-9a-f]+)$/.exec(treeHeaders[0] ?? '');
  if (treeHeaders.length !== 1 || !match || !objectIdPattern(format).test(match[1])) {
    throw new OutboundContentError('selected commit tree identity is malformed');
  }
  return match[1];
}

function parseGitTreeObject(content: Buffer, format: GitObjectFormat): Array<{
  mode: string;
  name: string;
  type: 'blob' | 'tree' | 'commit';
  objectId: string;
}> {
  const entries: Array<{ mode: string; name: string; type: 'blob' | 'tree' | 'commit'; objectId: string }> = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const objectIdBytes = format === 'sha1' ? 20 : 32;
  let cursor = 0;
  while (cursor < content.length) {
    const modeEnd = content.indexOf(32, cursor);
    const nameEnd = modeEnd < 0 ? -1 : content.indexOf(0, modeEnd + 1);
    if (modeEnd <= cursor || nameEnd <= modeEnd + 1
      || nameEnd + 1 + objectIdBytes > content.length) {
      throw new OutboundContentError('selected commit tree object is malformed');
    }
    const mode = content.subarray(cursor, modeEnd).toString('ascii');
    const nameBytes = content.subarray(modeEnd + 1, nameEnd);
    let name: string;
    try {
      name = decoder.decode(nameBytes);
    } catch {
      throw new OutboundContentError('ambiguous repository path identity');
    }
    if (!name || name.includes('/') || name.includes('\\')) {
      throw new OutboundContentError('ambiguous repository path identity');
    }
    const type = mode === '40000'
      ? 'tree'
      : mode === '160000'
        ? 'commit'
        : mode === '100644' || mode === '100755' || mode === '120000'
          ? 'blob'
          : undefined;
    if (!type) {
      throw new OutboundContentError('selected commit tree entry mode is unsupported');
    }
    const oidStart = nameEnd + 1;
    entries.push({
      mode,
      name,
      type,
      objectId: content.subarray(oidStart, oidStart + objectIdBytes).toString('hex'),
    });
    cursor = oidStart + objectIdBytes;
  }
  return entries;
}

async function readCommitTree(
  workDir: string,
  executable: string,
  rootTreeId: string,
  format: GitObjectFormat,
  timeoutMs: number,
  hashBudget: GitNativeHashBudget,
): Promise<CommitTreeDirectory> {
  const root: CommitTreeDirectory = { directories: new Map(), files: new Map() };
  let level: CommitTreeObjectTraversalItem[] = [{
    objectId: rootTreeId,
    directory: root,
    relativeDirectory: '',
  }];
  let entryCount = 0;
  let treeBytesRead = 0;

  while (level.length > 0) {
    const remainingBytes = MAX_REPOSITORY_TREE_MANIFEST_BYTES - treeBytesRead;
    if (remainingBytes <= 0) {
      throw new OutboundContentError('repository tree objects exceed their byte limit');
    }
    const trees = await readGitObjectsBatch(
      workDir,
      executable,
      format,
      level.map(item => ({
        objectId: item.objectId,
        expectedType: 'tree',
        maximumBytes: remainingBytes,
      })),
      remainingBytes,
      timeoutMs,
      'selected commit tree object',
      hashBudget,
    );
    treeBytesRead += trees.reduce((total, tree) => total + tree.content.length, 0);
    const nextLevel: CommitTreeObjectTraversalItem[] = [];
    for (let index = 0; index < level.length; index += 1) {
      const item = level[index];
      const parsed = parseGitTreeObject(trees[index].content, format);
      for (const entry of parsed) {
        entryCount += 1;
        if (entryCount > MAX_REPOSITORY_ENTRIES) {
          throw new OutboundContentError('repository entry count exceeds its limit');
        }
        const relativePath = item.relativeDirectory
          ? `${item.relativeDirectory}/${entry.name}`
          : entry.name;
        validatePath(relativePath);
        if (entry.type === 'tree') {
          if (item.directory.files.has(entry.name) || item.directory.directories.has(entry.name)) {
            throw new OutboundContentError('ambiguous repository tree identity');
          }
          const child = { directories: new Map<string, CommitTreeDirectory>(), files: new Map<string, GitTreeEntry>() };
          item.directory.directories.set(entry.name, child);
          if (relativePath.split('/').length >= MAX_REPOSITORY_PATH_DEPTH) {
            throw new OutboundContentError('repository path exceeds its depth limit');
          }
          nextLevel.push({
            objectId: entry.objectId,
            directory: child,
            relativeDirectory: relativePath,
          });
        } else {
          if (item.directory.files.has(entry.name) || item.directory.directories.has(entry.name)) {
            throw new OutboundContentError('ambiguous repository tree identity');
          }
          item.directory.files.set(entry.name, {
            path: relativePath,
            mode: entry.mode,
            type: entry.type,
            objectId: entry.objectId,
            bytes: undefined,
          });
        }
      }
    }
    level = nextLevel;
  }

  return root;
}

export function verifyCommitBlobContent(
  objectId: string,
  expectedBytes: number | undefined,
  content: Buffer,
  format: GitObjectFormat = 'sha1',
): Buffer {
  if (expectedBytes === undefined || content.length !== expectedBytes) {
    throw new OutboundContentError('selected commit blob content length is invalid');
  }
  return verifyGitObjectContent(objectId, 'blob', content, format);
}

async function readCommitBlobsBatch(
  workDir: string,
  executable: string,
  format: GitObjectFormat,
  entries: readonly GitTreeEntry[],
  timeoutMs: number,
  label: string,
  hashBudget: GitNativeHashBudget,
): Promise<Map<string, Buffer>> {
  if (entries.length === 0) return new Map();
  const contents = new Map<string, Buffer>();
  const idLength = format === 'sha1' ? 40 : 64;
  const totalBytes = entries.reduce((total, entry) => total + (entry.bytes ?? 0), 0);
  const objects = await readGitObjectsBatch(
    workDir,
    executable,
    format,
    entries.map(entry => {
      if (entry.type !== 'blob' || entry.bytes === undefined) {
        throw new OutboundContentError(`${label} object metadata is invalid`);
      }
      return {
        objectId: entry.objectId,
        expectedType: 'blob',
        expectedBytes: entry.bytes,
        maximumBytes: entry.bytes,
      };
    }),
    totalBytes + entries.length * (idLength + 32),
    timeoutMs,
    label,
    hashBudget,
  );
  for (let index = 0; index < entries.length; index += 1) {
    contents.set(entries[index].path, objects[index].content);
  }
  return contents;
}

async function gitConfigHasKeyMatching(
  workDir: string,
  executable: string,
  pattern: string,
  timeoutMs: number,
): Promise<boolean> {
  try {
    const output = await execGit(
      workDir,
      executable,
      ['config', '--no-includes', '--show-scope', '--name-only', '--get-regexp', pattern],
      64_000,
      timeoutMs,
    );
    return output.toString('utf8').split(/\r?\n/).some(line => {
      const [scope] = line.split(/\s+/, 1);
      return scope === 'local' || scope === 'worktree';
    });
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 1) {
      return false;
    }
    throw error;
  }
}

async function assertRepositoryObjectStoreIsLocal(
  workDir: string,
  executable: string,
  timeoutMs: number,
): Promise<void> {
  const commonDirectory = (await execGit(
    workDir,
    executable,
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    4_096,
    timeoutMs,
  )).toString('utf8').trim();
  if (!path.isAbsolute(commonDirectory)) {
    throw new OutboundContentError('repository object store location is ambiguous');
  }
  const alternatesFile = path.join(commonDirectory, 'objects', 'info', 'alternates');
  const httpAlternatesFile = path.join(commonDirectory, 'objects', 'info', 'http-alternates');
  for (const alternateFile of [alternatesFile, httpAlternatesFile]) {
    try {
      await fs.lstat(alternateFile);
      throw new OutboundContentError('external Git object alternates are not permitted');
    } catch (error) {
      if (error instanceof OutboundContentError) throw error;
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOENT') {
        throw error;
      }
    }
  }

  const hasConfigIncludes = await gitConfigHasKeyMatching(
    workDir,
    executable,
    '^(include\\.path|includeif\\..*\\.path)$',
    timeoutMs,
  );
  const hasSshCommand = await gitConfigHasKeyMatching(
    workDir,
    executable,
    '^core\\.sshcommand$',
    timeoutMs,
  );
  const hasAskPass = await gitConfigHasKeyMatching(
    workDir,
    executable,
    '^core\\.askpass$',
    timeoutMs,
  );
  const hasHttpConfig = await gitConfigHasKeyMatching(
    workDir,
    executable,
    '^http\\..*$',
    timeoutMs,
  );
  const hasPartialClone = await gitConfigHasKeyMatching(
    workDir,
    executable,
    '^(extensions\\.partialclone|remote\\..*\\.(promisor|partialclonefilter))$',
    timeoutMs,
  );
  const hasExternalFilter = await gitConfigHasKeyMatching(
    workDir,
    executable,
    '^filter\\..*\\.(clean|smudge|process)$',
    timeoutMs,
  );
  const hasUrlRewrite = await gitConfigHasKeyMatching(
    workDir,
    executable,
    '^url\\..*\\.insteadof$',
    timeoutMs,
  );
  if (hasConfigIncludes) {
    throw new OutboundContentError('Git configuration includes are not permitted');
  }
  if (hasSshCommand) {
    throw new OutboundContentError('configured SSH commands are not permitted');
  }
  if (hasAskPass) {
    throw new OutboundContentError('configured Git askpass helpers are not permitted');
  }
  if (hasHttpConfig) {
    throw new OutboundContentError('repository HTTP configuration is not permitted');
  }
  if (hasPartialClone) {
    throw new OutboundContentError('partial Git object stores are not permitted');
  }
  if (hasExternalFilter) {
    throw new OutboundContentError('configured Git filters are not permitted');
  }
  if (hasUrlRewrite) {
    throw new OutboundContentError('configured Git URL rewrites are not permitted');
  }
}

async function getRepositoryObjectFormat(
  workDir: string,
  executable: string,
  timeoutMs: number,
): Promise<GitObjectFormat> {
  const formatName = (await execGit(
    workDir,
    executable,
    ['rev-parse', '--show-object-format=storage'],
    128,
    timeoutMs,
  )).toString('ascii').trim();
  if (formatName !== 'sha1' && formatName !== 'sha256') {
    throw new OutboundContentError('repository uses an unsupported Git object format');
  }
  return formatName;
}

async function collectGitSha1BackendEvidence(
  workDir: string,
  executable: string,
  version: string,
  timeoutMs: number,
): Promise<GitSha1BackendEvidence> {
  return verifyGitSha1Backend(version, {
    identifyExecutable: () => identifyTrustedGitExecutable(executable),
    getBuildOptions: async () => (await execGit(
      workDir,
      executable,
      ['--version', '--build-options'],
      8_192,
      timeoutMs,
    )).toString('utf8'),
  });
}

async function walkCommitTree(
  workDir: string,
  executable: string,
  format: GitObjectFormat,
  timeoutMs: number,
  root: CommitTreeDirectory,
  rootRules: readonly IgnoreRule[],
  hashBudget: GitNativeHashBudget,
): Promise<GitTreeEntry[]> {
  const files: GitTreeEntry[] = [];
  const ignoreReadBudget = { bytesRead: 0 };
  let level: CommitTreeTraversalItem[] = [{
    directory: root,
    relativeDirectory: '',
    inheritedRules: rootRules,
  }];

  while (level.length > 0) {
    const ignoreEntries: GitTreeEntry[] = [];
    let levelBytes = 0;
    for (const item of level) {
      const entry = item.directory.files.get('.gitignore');
      if (!entry) continue;
      if (entry.mode !== '100644' && entry.mode !== '100755') {
        throw new OutboundContentError('symbolic links and reparse points are not allowed');
      }
      if (entry.type !== 'blob') {
        throw new OutboundContentError('repository .gitignore object is unreadable');
      }
      ignoreEntries.push(entry);
    }
    await readGitObjectSizesBatch(workDir, executable, format, ignoreEntries, timeoutMs);
    for (const entry of ignoreEntries) {
      if (entry.bytes === undefined) {
        throw new OutboundContentError('repository .gitignore object is unreadable');
      }
      const remainingBytes = MAX_GITIGNORE_TOTAL_BYTES - ignoreReadBudget.bytesRead;
      if (entry.bytes > remainingBytes - levelBytes) {
        throw new OutboundContentError('repository .gitignore files exceed their aggregate byte limit');
      }
      if (entry.bytes > MAX_GITIGNORE_BYTES) {
        throw new OutboundContentError('repository input exceeds its byte limit');
      }
      levelBytes += entry.bytes;
    }
    const ignoreContents = await readCommitBlobsBatch(
      workDir,
      executable,
      format,
      ignoreEntries,
      timeoutMs,
      'selected commit ignore object',
      hashBudget,
    );
    ignoreReadBudget.bytesRead += levelBytes;

    const nextLevel: CommitTreeTraversalItem[] = [];
    for (const item of level) {
      const rules = [...item.inheritedRules];
      const ignoreEntry = item.directory.files.get('.gitignore');
      if (ignoreEntry) {
        const buffer = ignoreContents.get(ignoreEntry.path);
        if (!buffer) {
          throw new OutboundContentError('repository .gitignore object is unreadable');
        }
        rules.push({
          base: item.relativeDirectory,
          matcher: ignoreFactory().add(decodeRepositoryText(buffer)),
        });
      }

      const children = [
        ...[...item.directory.directories.entries()].map(([name, child]) => ({ name, child })),
        ...[...item.directory.files.entries()].map(([name, entry]) => ({ name, entry })),
      ].sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);

      for (const child of children) {
        const relativePath = item.relativeDirectory
          ? `${item.relativeDirectory}/${child.name}`
          : child.name;
        validatePath(relativePath);
        if (isHardExcludedPath(relativePath) || child.name === '.gitignore') continue;
        if (isIgnored(relativePath, rules)) continue;

        if ('child' in child) {
          nextLevel.push({
            directory: child.child,
            relativeDirectory: relativePath,
            inheritedRules: rules,
          });
          continue;
        }
        if (child.entry.mode === '120000') {
          throw new OutboundContentError('symbolic links and reparse points are not allowed');
        }
        if (child.entry.type === 'commit') continue;
        if (!isTextPath(relativePath)) continue;
        if (child.entry.type !== 'blob'
          || (child.entry.mode !== '100644' && child.entry.mode !== '100755')) {
          throw new OutboundContentError('unknown repository path type');
        }
        files.push(child.entry);
      }
    }
    level = nextLevel;
  }
  await readGitObjectSizesBatch(workDir, executable, format, files, timeoutMs);
  return files;
}

export async function snapshotRepo(
  workDir: string,
  _git: SimpleGit,
  options: SnapshotRepoOptions = {},
): Promise<RepoSnapshot> {
  const config = await getConfig();
  const timeoutMs = options.timeoutMs ?? GIT_OBJECT_READ_TIMEOUT_MS;
  const hashBudget = createGitNativeHashBudget();
  const executable = await resolveTrustedGitExecutable(
    workDir,
    options.gitExecutable ?? config.GIT_EXECUTABLE_PATH,
  );
  const version = await getGitExecutableVersion(workDir, executable, timeoutMs);
  await assertRepositoryObjectStoreIsLocal(workDir, executable, timeoutMs);
  const format = await getRepositoryObjectFormat(workDir, executable, timeoutMs);
  const evidence = await qualifyGitSha1Backend(
    format,
    () => collectGitSha1BackendEvidence(workDir, executable, version, timeoutMs),
  );
  if (evidence) options.onGitBackendEvidence?.(evidence);
  let sha: string;
  try {
    sha = (await execGit(
      workDir,
      executable,
      ['rev-parse', '--verify', 'HEAD'],
      256,
      timeoutMs,
    )).toString('ascii').trim();
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 128) {
      throw new OutboundContentError('required repository source identity is missing or unreadable');
    }
    throw error;
  }
  if (!objectIdPattern(format).test(sha)) {
    throw new OutboundContentError('required repository source identity is missing or unreadable');
  }
  await options.afterCommitSelected?.(sha);

  const [commit] = await readGitObjectsBatch(
    workDir,
    executable,
    format,
    [{
    objectId: sha,
    expectedType: 'commit',
    maximumBytes: MAX_GIT_COMMIT_OBJECT_BYTES,
    }],
    MAX_GIT_COMMIT_OBJECT_BYTES + 128,
    timeoutMs,
    'selected commit object',
    hashBudget,
  );
  const rootTreeId = parseCommitTreeObject(commit.content, format);
  const commitTree = await readCommitTree(workDir, executable, rootTreeId, format, timeoutMs, hashBudget);
  const recentChanges = (await execGit(
    workDir,
    executable,
    [
    '--no-pager',
    'log',
    '--format=%H',
    '--max-count=20',
    sha,
    '--no-color',
    '--no-decorate',
    '--no-show-signature',
    ],
    MAX_RECENT_CHANGES_BYTES,
    timeoutMs,
  )).toString('ascii').trim();
  if (Buffer.byteLength(recentChanges, 'utf8') > MAX_RECENT_CHANGES_BYTES
    || recentChanges.split(/\r?\n/).length > 20
    || recentChanges.split(/\r?\n/).some(line => !objectIdPattern(format).test(line))
    || recentChanges.split(/\r?\n/)[0] !== sha) {
    throw new OutboundContentError('repository history is missing, ambiguous, or exceeds its byte limit');
  }
  const rootRules = [{ base: '', matcher: ignoreFactory().add(DEFAULT_IGNORES) }];
  const all = await walkCommitTree(workDir, executable, format, timeoutMs, commitTree, rootRules, hashBudget);
  all.sort((a, b) => scoreFile(a.path) - scoreFile(b.path)
    || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const fileLimit = Math.min(config.MAX_CONTEXT_FILES, MAX_REPOSITORY_TEXT_FILES);
  const byteLimit = Math.min(config.MAX_CONTEXT_BYTES, MAX_REPOSITORY_CONTEXT_BYTES);
  const omissionReasons: Partial<Record<RepoSnapshotOmissionReason, number>> = {};
  const selected: GitTreeEntry[] = [];
  let reservedBytes = 0;
  const recordOmission = (reason: RepoSnapshotOmissionReason): void => {
    omissionReasons[reason] = (omissionReasons[reason] ?? 0) + 1;
  };
  for (const entry of all) {
    if (entry.bytes === undefined || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0) {
    throw new OutboundContentError('repository file size identity is ambiguous');
    }
    if (entry.bytes === 0) {
    recordOmission('empty-file');
    continue;
    }
    if (entry.bytes > MAX_REPOSITORY_TEXT_FILE_BYTES) {
    recordOmission('per-file-byte-limit');
    continue;
    }
    if (selected.length >= fileLimit) {
    recordOmission('file-count-limit');
    continue;
    }
    const cost = entry.bytes + Buffer.byteLength(entry.path, 'utf8') + 128;
    if (reservedBytes + cost > byteLimit) {
    recordOmission('aggregate-byte-limit');
    continue;
    }
    selected.push(entry);
    reservedBytes += cost;
  }

  const selectedContents = await readCommitBlobsBatch(
    workDir,
    executable,
    format,
    selected,
    timeoutMs,
    'selected commit blob',
    hashBudget,
  );
  const files: RepoFile[] = [];
  let total = 0;
  for (const entry of selected) {
    const buffer = selectedContents.get(entry.path);
    if (!buffer) throw new OutboundContentError('selected commit blob response is incomplete');
    if (buffer.length === 0) {
    recordOmission('empty-file');
    continue;
    }
    const content = decodeRepositoryText(buffer);
    try {
    assertSafeOutboundText(content, 'repository text');
    } catch (error) {
    if (!(error instanceof OutboundContentError)) throw error;
    if (error.message.includes('rejected credential format')) {
      recordOmission('sensitive-content');
      continue;
    }
    if (error.message.includes('unsupported binary data')) {
      recordOmission('unsupported-content');
      continue;
    }
    throw error;
    }
    total += buffer.length + Buffer.byteLength(entry.path, 'utf8') + 128;
    files.push({ path: entry.path, bytes: buffer.length, content });
  }
  if (files.length === 0) {
    throw new OutboundContentError('required repository text context is missing');
  }

  const coverage = {
    eligibleTextFileCount: all.length,
    selectedTextFileCount: files.length,
    omittedTextFileCount: all.length - files.length,
    omissionReasons,
  };
  if (total > byteLimit || Object.values(omissionReasons).reduce((sum, count) => sum + (count ?? 0), 0)
    !== coverage.omittedTextFileCount) {
    throw new OutboundContentError('repository snapshot coverage or byte budget is inconsistent');
  }
  const packageHints = derivePackageHints(files);

  return {
    owner: config.GITHUB_OWNER,
    repo: config.GITHUB_REPO,
    baseBranch: config.BASE_BRANCH,
    commitSha: sha,
    generatedAt: new Date().toISOString(),
    fileCount: files.length,
    files,
    recentChanges,
    packageHints,
    coverage,
  };
}

function scoreFile(file: string): number {
  if (file === 'README.md') return 0;
  if (file === 'package.json') return 1;
  if (file.includes('/src/') || file.startsWith('src/')) return 2;
  if (file.includes('/app/') || file.startsWith('app/')) return 3;
  if (file.includes('/components/') || file.startsWith('components/')) return 4;
  if (file.includes('test') || file.includes('spec')) return 5;
  return 10;
}
