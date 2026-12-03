import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import type { Ignore } from 'ignore';
import { simpleGit, type SimpleGit } from 'simple-git';
import type { RepoSnapshot, RepoFile } from './types.js';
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

async function getConfig(): Promise<AppConfig> {
  configPromise ??= import('./config.js').then(module => module.config);
  return configPromise;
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
type CommitTreeDirectory = {
  directories: Map<string, CommitTreeDirectory>;
  files: Map<string, GitTreeEntry>;
};
type CommitTreeTraversalItem = {
  directory: CommitTreeDirectory;
  relativeDirectory: string;
  inheritedRules: readonly IgnoreRule[];
};

const MAX_REPOSITORY_TREE_MANIFEST_BYTES =
  MAX_REPOSITORY_ENTRIES * (MAX_REPOSITORY_PATH_BYTES + 96);
const GIT_OBJECT_READ_TIMEOUT_MS = 30_000;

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
  try {
    await fs.access(path.join(workDir, '.git'));
  } catch {
    await simpleGit().clone(config.REPO_URL, workDir, ['--depth', '1', '--branch', config.BASE_BRANCH]);
  }
  const git = simpleGit(workDir);
  await git.fetch(['origin', config.BASE_BRANCH, '--depth', '1']);
  await git.checkout(config.BASE_BRANCH);
  await git.pull('origin', config.BASE_BRANCH, { '--ff-only': null });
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

function parseCommitTreeManifest(manifest: Buffer): CommitTreeDirectory {
  const root: CommitTreeDirectory = { directories: new Map(), files: new Map() };
  const entryPaths = new Set<string>();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let cursor = 0;

  while (cursor < manifest.length) {
    const terminator = manifest.indexOf(0, cursor);
    if (terminator < 0) {
      throw new OutboundContentError('selected commit tree manifest is malformed');
    }
    const record = manifest.subarray(cursor, terminator);
    cursor = terminator + 1;
    const tab = record.indexOf(9);
    if (tab <= 0) {
      throw new OutboundContentError('selected commit tree manifest is malformed');
    }
    const header = record.subarray(0, tab).toString('ascii');
    const match = /^([0-7]{6}) (blob|commit) ([0-9a-f]{40}) +(\d+|BAD|-)$/.exec(header);
    if (!match) {
      throw new OutboundContentError('selected commit tree manifest is malformed');
    }

    let relativePath: string;
    try {
      relativePath = decoder.decode(record.subarray(tab + 1));
    } catch {
      throw new OutboundContentError('ambiguous repository path identity');
    }
    validatePath(relativePath);
    const size = /^\d+$/.test(match[4]) ? Number(match[4]) : undefined;
    if (size !== undefined && (!Number.isSafeInteger(size) || size < 0)) {
      throw new OutboundContentError('repository file size identity is ambiguous');
    }

    const components = relativePath.split('/');
    let directory = root;
    for (let index = 0; index < components.length - 1; index += 1) {
      const component = components[index];
      const parentPath = components.slice(0, index + 1).join('/');
      entryPaths.add(parentPath);
      if (entryPaths.size > MAX_REPOSITORY_ENTRIES) {
        throw new OutboundContentError('repository entry count exceeds its limit');
      }
      if (directory.files.has(component)) {
        throw new OutboundContentError('ambiguous repository tree identity');
      }
      let child = directory.directories.get(component);
      if (!child) {
        child = { directories: new Map(), files: new Map() };
        directory.directories.set(component, child);
      }
      directory = child;
    }

    const fileName = components[components.length - 1];
    if (directory.files.has(fileName) || directory.directories.has(fileName)) {
      throw new OutboundContentError('ambiguous repository tree identity');
    }
    entryPaths.add(relativePath);
    if (entryPaths.size > MAX_REPOSITORY_ENTRIES) {
      throw new OutboundContentError('repository entry count exceeds its limit');
    }
    directory.files.set(fileName, {
      path: relativePath,
      mode: match[1],
      type: match[2],
      objectId: match[3],
      bytes: size,
    });
  }
  return root;
}

async function readCommitTreeManifest(workDir: string, commitSha: string): Promise<Buffer> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['--no-replace-objects', 'ls-tree', '-r', '-l', '-z', '--full-tree', commitSha],
      {
        cwd: workDir,
        encoding: 'buffer',
        maxBuffer: MAX_REPOSITORY_TREE_MANIFEST_BYTES,
        timeout: GIT_OBJECT_READ_TIMEOUT_MS,
        windowsHide: true,
      },
    );
    if (!Buffer.isBuffer(stdout)) {
      throw new OutboundContentError('selected commit tree manifest is unreadable');
    }
    return stdout;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error
      && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new OutboundContentError('selected commit tree manifest exceeds its byte limit');
    }
    throw error;
  }
}

export function verifyCommitBlobContent(
  objectId: string,
  expectedBytes: number | undefined,
  content: Buffer,
): Buffer {
  if (expectedBytes === undefined || content.length !== expectedBytes) {
    throw new OutboundContentError('selected commit blob content length is invalid');
  }
  const actualObjectId = createHash('sha1')
    .update(`blob ${content.length}\0`, 'ascii')
    .update(content)
    .digest('hex');
  if (actualObjectId !== objectId) {
    throw new OutboundContentError('selected commit blob identity is invalid');
  }
  return content;
}

async function readCommitBlob(
  workDir: string,
  entry: GitTreeEntry,
  maximumBytes: number,
): Promise<Buffer> {
  if (entry.type !== 'blob' || (entry.mode !== '100644' && entry.mode !== '100755')
    || entry.bytes === undefined) {
    throw new OutboundContentError('selected commit file is not a regular blob');
  }
  if (entry.bytes > maximumBytes) {
    throw new OutboundContentError('repository input exceeds its byte limit');
  }

  let stdout: Buffer | string;
  try {
    ({ stdout } = await execFileAsync(
      'git',
      ['--no-replace-objects', 'cat-file', 'blob', entry.objectId],
      {
        cwd: workDir,
        encoding: 'buffer',
        maxBuffer: maximumBytes + 1,
        timeout: GIT_OBJECT_READ_TIMEOUT_MS,
        windowsHide: true,
      },
    ));
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error
      && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new OutboundContentError('selected commit blob exceeds its declared byte limit');
    }
    throw error;
  }
  if (!Buffer.isBuffer(stdout)) {
    throw new OutboundContentError('selected commit blob is unreadable');
  }
  return verifyCommitBlobContent(entry.objectId, entry.bytes, stdout);
}

async function readCommitBlobsBatch(
  workDir: string,
  entries: readonly GitTreeEntry[],
): Promise<Map<string, Buffer>> {
  if (entries.length === 0) return new Map();
  const expectedContentBytes = entries.reduce((total, entry) => total + (entry.bytes ?? 0), 0);
  const maximumOutputBytes = expectedContentBytes + entries.length * 96;
  const child = spawn('git', ['--no-replace-objects', 'cat-file', '--batch'], {
    cwd: workDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const chunks: Buffer[] = [];
  let outputBytes = 0;
  let outputExceeded = false;
  let timedOut = false;
  let inputError: Error | undefined;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, GIT_OBJECT_READ_TIMEOUT_MS);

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
        reject(new OutboundContentError('selected commit ignore objects exceed their byte limit'));
      } else if (timedOut) {
        reject(new OutboundContentError('selected commit ignore object read timed out'));
      } else if (inputError && !('code' in inputError && inputError.code === 'EPIPE')) {
        reject(inputError);
      } else if (code !== 0) {
        reject(new OutboundContentError('selected commit ignore object is unreadable'));
      } else {
        resolve();
      }
    });
  });
  child.stdin.end(`${entries.map(entry => entry.objectId).join('\n')}\n`, 'ascii');
  try {
    await processResult;
  } finally {
    clearTimeout(timeout);
  }

  const output = Buffer.concat(chunks, outputBytes);
  const contents = new Map<string, Buffer>();
  let cursor = 0;
  for (const entry of entries) {
    const headerEnd = output.indexOf(10, cursor);
    if (headerEnd < 0) {
      throw new OutboundContentError('selected commit ignore object response is malformed');
    }
    const header = output.subarray(cursor, headerEnd).toString('ascii');
    const match = /^([0-9a-f]{40}) blob (\d+)$/.exec(header);
    if (!match || match[1] !== entry.objectId || Number(match[2]) !== entry.bytes
      || entry.bytes === undefined) {
      throw new OutboundContentError('selected commit ignore object identity is invalid');
    }
    const contentStart = headerEnd + 1;
    const contentEnd = contentStart + entry.bytes;
    if (contentEnd >= output.length || output[contentEnd] !== 10) {
      throw new OutboundContentError('selected commit ignore object content length is invalid');
    }
    const content = Buffer.from(output.subarray(contentStart, contentEnd));
    verifyCommitBlobContent(entry.objectId, entry.bytes, content);
    contents.set(entry.path, content);
    cursor = contentEnd + 1;
  }
  if (cursor !== output.length) {
    throw new OutboundContentError('selected commit ignore object response has trailing bytes');
  }
  return contents;
}

async function walkCommitTree(
  workDir: string,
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
      if (entry.type !== 'blob' || entry.bytes === undefined) {
        throw new OutboundContentError('repository .gitignore object is unreadable');
      }
      const remainingBytes = MAX_GITIGNORE_TOTAL_BYTES - ignoreReadBudget.bytesRead;
      if (entry.bytes > remainingBytes - levelBytes) {
        throw new OutboundContentError('repository .gitignore files exceed their aggregate byte limit');
      }
      if (entry.bytes > MAX_GITIGNORE_BYTES) {
        throw new OutboundContentError('repository input exceeds its byte limit');
      }
      ignoreEntries.push(entry);
      levelBytes += entry.bytes;
    }
    const ignoreContents = await readCommitBlobsBatch(workDir, ignoreEntries);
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
          || (child.entry.mode !== '100644' && child.entry.mode !== '100755')
          || child.entry.bytes === undefined) {
          throw new OutboundContentError('unknown repository path type');
        }
        if (child.entry.bytes > MAX_REPOSITORY_TEXT_FILE_BYTES) {
          throw new OutboundContentError('repository text file exceeds its per-file byte limit');
        }
        files.push(child.entry);
      }
    }
    level = nextLevel;
  }
  return files;
}

export async function snapshotRepo(workDir: string, git: SimpleGit): Promise<RepoSnapshot> {
  const config = await getConfig();
  const sha = (await git.revparse(['HEAD'])).trim();
  if (!/^[0-9a-f]{40}$/i.test(sha)) {
    throw new OutboundContentError('required repository source identity is missing or unreadable');
  }
  const recentChanges = (await git.raw([
    '--no-replace-objects',
    'log',
    '--format=%H',
    '--max-count=20',
    sha,
  ])).trim();
  if (Buffer.byteLength(recentChanges, 'utf8') > MAX_RECENT_CHANGES_BYTES
    || recentChanges.split(/\r?\n/).some(line => !/^[0-9a-f]{40}$/i.test(line))) {
    throw new OutboundContentError('repository history is missing, ambiguous, or exceeds its byte limit');
  }
  const rootRules = [{ base: '', matcher: ignoreFactory().add(DEFAULT_IGNORES) }];
  const commitTree = parseCommitTreeManifest(await readCommitTreeManifest(workDir, sha));
  const all = await walkCommitTree(workDir, commitTree, rootRules);
  all.sort((a, b) => scoreFile(a.path) - scoreFile(b.path));

  const files: RepoFile[] = [];
  let total = 0;
  for (const entry of all) {
    if (entry.bytes === 0) continue;
    if (files.length >= Math.min(config.MAX_CONTEXT_FILES, MAX_REPOSITORY_TEXT_FILES)) {
      throw new OutboundContentError('repository context exceeds the configured file limit');
    }
    if (total + (entry.bytes ?? 0) > Math.min(config.MAX_CONTEXT_BYTES, MAX_REPOSITORY_CONTEXT_BYTES)) {
      throw new OutboundContentError('repository context exceeds the configured aggregate byte limit');
    }
    const buffer = await readCommitBlob(workDir, entry, MAX_REPOSITORY_TEXT_FILE_BYTES);
    if (buffer.length === 0) continue;
    const content = decodeRepositoryText(buffer);
    assertSafeOutboundText(content, 'repository text');
    total += buffer.length;
    files.push({ path: entry.path, bytes: buffer.length, content });
  }
  if (files.length === 0) {
    throw new OutboundContentError('required repository text context is missing');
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
    packageHints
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
