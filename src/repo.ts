import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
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
const execFileAsync = promisify(execFile);
let configPromise: Promise<AppConfig> | undefined;
const DISABLED_GIT_HOOKS_PATH = path.join(os.tmpdir(), `jackhammer-no-hooks-${randomUUID()}`);
const SAFE_GIT_COMMAND_CONFIG = [
  '-c',
  'credential.helper=',
  '-c',
  'credential.interactive=never',
  '-c',
  `core.hooksPath=${DISABLED_GIT_HOOKS_PATH}`,
  '-c',
  'protocol.ext.allow=never',
  '-c',
  'protocol.file.allow=never',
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

function gitEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('GIT_')) delete env[key];
  }
  return { ...env, ...SAFE_GIT_ENVIRONMENT };
}

export async function resolveTrustedGitExecutable(
  workDir: string,
  explicitPath?: string,
): Promise<string> {
  const canonicalRoot = await fs.realpath(workDir);
  const candidates = explicitPath
    ? [explicitPath]
    : (process.env.PATH ?? '')
      .split(path.delimiter)
      .filter(Boolean)
      .map(directory => {
        const absoluteDirectory = path.resolve(directory);
        return path.join(absoluteDirectory, process.platform === 'win32' ? 'git.exe' : 'git');
      });

  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate) || isWithinPath(path.resolve(workDir), path.resolve(candidate))) {
      if (explicitPath) {
        throw new OutboundContentError('trusted Git executable must be an absolute path outside the repository');
      }
      continue;
    }
    try {
      const executablePath = await fs.realpath(candidate);
      if (isWithinPath(canonicalRoot, executablePath)) continue;
      const stat = await fs.stat(executablePath);
      if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o111) === 0)) continue;
      return executablePath;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error
        && ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(String(error.code))) {
        if (explicitPath) {
          throw new OutboundContentError('trusted absolute Git executable is unavailable');
        }
        continue;
      }
      throw error;
    }
  }
  throw new OutboundContentError('trusted absolute Git executable is unavailable');
}

export async function createTrustedGit(workDir: string): Promise<SimpleGit> {
  const executable = await resolveTrustedGitExecutable(workDir);
  const git = simpleGit({
    baseDir: workDir,
    binary: executable,
    unsafe: {
      allowUnsafeCustomBinary: true,
      allowUnsafeCredentialHelper: true,
      allowUnsafeHooksPath: true,
      allowUnsafeProtocolOverride: true,
      allowUnsafeConfigPaths: true,
      allowUnsafePager: true,
    },
    allowEnvironment: SAFE_GIT_ENVIRONMENT_KEYS,
    config: SAFE_GIT_COMMAND_CONFIG.filter((_, index) => index % 2 === 1),
    timeout: { block: GIT_OBJECT_READ_TIMEOUT_MS },
  });
  git.env(SAFE_GIT_ENVIRONMENT);
  return git;
}

async function execGit(
  workDir: string,
  executable: string,
  args: string[],
  maxBuffer: number,
  timeoutMs: number,
): Promise<Buffer> {
  try {
    const { stdout } = await execFileAsync(
      executable,
      [...SAFE_GIT_COMMAND_CONFIG, '--no-replace-objects', ...args],
      {
        cwd: workDir,
        encoding: 'buffer',
        env: gitEnvironment(),
        maxBuffer,
        timeout: timeoutMs,
        windowsHide: true,
      },
    );
    if (!Buffer.isBuffer(stdout)) {
      throw new OutboundContentError('trusted Git output is unreadable');
    }
    return stdout;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error) {
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        throw new OutboundContentError('trusted Git output exceeds its byte limit');
      }
      if (error.code === 'ETIMEDOUT' || ('killed' in error && error.killed === true)) {
        throw new OutboundContentError('trusted Git command timed out');
      }
    }
    throw error;
  }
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
  await fs.mkdir(path.dirname(workDir), { recursive: true });
  const parentGit = await createTrustedGit(path.dirname(workDir));
  try {
    await fs.access(path.join(workDir, '.git'));
  } catch {
    await parentGit.clone(config.REPO_URL, workDir, [
      '--depth',
      '1',
      '--branch',
      config.BASE_BRANCH,
      '--no-checkout',
    ]);
  }
  const git = await createTrustedGit(workDir);
  const branchRef = `refs/remotes/jackhammer/${config.BASE_BRANCH}`;
  await git.raw(['check-ref-format', `refs/heads/${config.BASE_BRANCH}`]);
  await git.raw([
    'fetch',
    '--no-tags',
    '--depth=1',
    config.REPO_URL,
    `+refs/heads/${config.BASE_BRANCH}:${branchRef}`,
  ]);
  const commitSha = (await git.revparse([branchRef])).trim();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(commitSha)) {
    throw new OutboundContentError('required repository source identity is missing or unreadable');
  }
  await git.raw(['update-ref', `refs/heads/${config.BASE_BRANCH}`, commitSha]);
  await git.raw(['symbolic-ref', 'HEAD', `refs/heads/${config.BASE_BRANCH}`]);
  return git;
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
  input: string,
  maximumOutputBytes: number,
  timeoutMs: number,
  failureReason: string,
): Promise<Buffer> {
  const child = spawn(executable, [...SAFE_GIT_COMMAND_CONFIG, '--no-replace-objects', ...args], {
    cwd: workDir,
    env: gitEnvironment(),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const chunks: Buffer[] = [];
  let outputBytes = 0;
  let outputExceeded = false;
  let timedOut = false;
  let inputError: NodeJS.ErrnoException | undefined;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs);

  child.stdout.on('data', (chunk: Buffer | string) => {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (outputBytes + data.length > maximumOutputBytes) {
      outputExceeded = true;
      child.kill();
      return;
    }
    outputBytes += data.length;
    chunks.push(data);
  });
  child.stderr.on('data', () => {});
  child.stdin.on('error', error => {
    inputError = error;
  });

  const processResult = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      if (outputExceeded) {
        reject(new OutboundContentError('trusted Git output exceeds its byte limit'));
      } else if (timedOut) {
        reject(new OutboundContentError('trusted Git command timed out'));
      } else if (inputError && inputError.code !== 'EPIPE') {
        reject(inputError);
      } else if (code !== 0) {
        reject(new OutboundContentError(failureReason));
      } else {
        resolve();
      }
    });
  });
  child.stdin.end(input, 'ascii');
  try {
    await processResult;
  } finally {
    clearTimeout(timeout);
  }
  return Buffer.concat(chunks, outputBytes);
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

async function readGitObjectsBatch(
  workDir: string,
  executable: string,
  format: GitObjectFormat,
  requests: readonly GitObjectRequest[],
  maximumOutputBytes: number,
  timeoutMs: number,
  label: string,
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
      ['config', '--local', '--name-only', '--get-regexp', pattern],
      64_000,
      timeoutMs,
    );
    return output.length > 0;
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
  try {
    await fs.lstat(alternatesFile);
    throw new OutboundContentError('external Git object alternates are not permitted');
  } catch (error) {
    if (error instanceof OutboundContentError) throw error;
    if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOENT') {
      throw error;
    }
  }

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

async function walkCommitTree(
  workDir: string,
  executable: string,
  format: GitObjectFormat,
  timeoutMs: number,
  root: CommitTreeDirectory,
  rootRules: readonly IgnoreRule[],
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
  const executable = await resolveTrustedGitExecutable(workDir, options.gitExecutable);
  await assertRepositoryObjectStoreIsLocal(workDir, executable, timeoutMs);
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
  const format: GitObjectFormat = formatName;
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
  );
  const rootTreeId = parseCommitTreeObject(commit.content, format);
  const commitTree = await readCommitTree(workDir, executable, rootTreeId, format, timeoutMs);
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
  const all = await walkCommitTree(workDir, executable, format, timeoutMs, commitTree, rootRules);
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
