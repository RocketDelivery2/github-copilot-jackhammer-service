import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import fs, { type FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { deflateSync } from 'node:zlib';
import { simpleGit, type SimpleGit } from 'simple-git';
import { snapshotRepo, verifyCommitBlobContent } from '../repo.js';
import type { RepoSnapshot } from '../types.js';
import {
  MAX_GITIGNORE_BYTES,
  MAX_GITIGNORE_TOTAL_BYTES,
  MAX_REPOSITORY_TEXT_FILES,
  derivePackageHints,
  readBoundedRepositoryFile,
} from '../outbound-content.js';

describe('outbound repository safety', () => {
  const execFileAsync = promisify(execFile);

  async function withFixture<T>(run: (root: string) => Promise<T>): Promise<T> {
    const previousKey = process.env.OPENAI_API_KEY;
    const previousGithub = process.env.GITHUB_TOKEN;
    process.env.OPENAI_API_KEY = 'test-key';
    process.env.GITHUB_TOKEN = 'test-token';
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jackhammer-repo-'));
    try {
      await simpleGit(root).init();
      return await run(root);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
      if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previousKey;
      if (previousGithub === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = previousGithub;
    }
  }

  async function commitFixture(root: string): Promise<SimpleGit> {
    const git = simpleGit(root);
    await git.add(['-A']);
    await git.raw([
      '-c',
      'user.name=JackHammer Test',
      '-c',
      'user.email=jackhammer-tests@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'test fixture',
    ]);
    return git;
  }

  async function snapshotFixture(root: string): Promise<RepoSnapshot> {
    return snapshotRepo(root, await commitFixture(root));
  }

  async function removeLooseObject(root: string, git: SimpleGit, revisionPath: string): Promise<void> {
    const objectId = (await git.revparse([`HEAD:${revisionPath}`])).trim();
    await fs.rm(path.join(root, '.git', 'objects', objectId.slice(0, 2), objectId.slice(2)));
  }

  const unsupportedDescriptorReadReason =
    `descriptor-relative repository reads are unsupported on ${process.platform}`;

  function itWithHandleVerifiedReads(name: string, run: () => Promise<void>): void {
    it(name, {
      skip: process.platform === 'linux' ? false : unsupportedDescriptorReadReason,
    }, run);
  }

  function snapshotWithReadContent(content: string): RepoSnapshot {
    const file = {
      path: 'README.md',
      bytes: Buffer.byteLength(content, 'utf8'),
      content,
    };
    return {
      owner: 'RocketDelivery2',
      repo: 'github-copilot-jackhammer-service',
      baseBranch: 'main',
      commitSha: 'a'.repeat(40),
      generatedAt: new Date().toISOString(),
      fileCount: 1,
      files: [file],
      recentChanges: 'a'.repeat(40),
      packageHints: derivePackageHints([file]),
    };
  }

  it('rejects selected-commit blob content with an unexpected length or object identity', () => {
    const content = Buffer.from('pinned Git content');
    const objectId = createHash('sha1')
      .update(`blob ${content.length}\0`, 'ascii')
      .update(content)
      .digest('hex');
    assert.throws(
      () => verifyCommitBlobContent(objectId, content.length - 1, content),
      /content length is invalid/,
    );
    assert.throws(
      () => verifyCommitBlobContent('0'.repeat(40), content.length, content),
      /identity is invalid/,
    );
  });

  it('excludes pem, key, and nested env files from text context', async () => {
    await withFixture(async root => {
      await fs.writeFile(path.join(root, 'README.md'), '# Safe project');
      await fs.writeFile(path.join(root, 'private.pem'), '-----BEGIN PRIVATE KEY-----');
      await fs.writeFile(path.join(root, 'secret.key'), 'private-key-material');
      await fs.mkdir(path.join(root, 'nested'));
      await fs.writeFile(path.join(root, 'nested', '.env.local'), 'TOKEN=not-for-output');
      await fs.writeFile(path.join(root, 'credentials.json'), '{"token":"not-for-output"}');
      await fs.writeFile(path.join(root, '.npmrc'), '//registry.npmjs.org/:_authToken=not-for-output');
      await fs.mkdir(path.join(root, 'nested', '.git'));
      await fs.writeFile(path.join(root, 'nested', '.git', 'config'), '[remote]\nurl=private');

      const snapshot = await snapshotFixture(root);
      assert.equal(snapshot.files.some(file => /(?:\.pem|\.key|\.env|credentials\.json|\.npmrc|\.git)/i.test(file.path)), false);
    });
  });

  it('refuses symlink entries in the selected commit without following them', async () => {
    await withFixture(async root => {
      await fs.writeFile(path.join(root, 'README.md'), '# Safe project');
      const target = path.join(root, 'symlink-target.txt');
      await fs.writeFile(target, '../outside.txt');
      const git = simpleGit(root);
      await git.add(['-A']);
      const targetObjectId = (await git.hashObject(target, true)).trim();
      await git.raw(['update-index', '--add', '--cacheinfo', '120000', targetObjectId, 'escape.md']);
      await git.raw([
        '-c',
        'user.name=JackHammer Test',
        '-c',
        'user.email=jackhammer-tests@example.invalid',
        'commit',
        '--allow-empty',
        '-m',
        'symlink fixture',
      ]);
      await assert.rejects(
        () => snapshotRepo(root, git),
        /symbolic links and reparse points are not allowed/,
      );
    });
  });

  it('skips ordinary binary files without reading them', async () => {
    await withFixture(async root => {
      await fs.writeFile(path.join(root, 'README.md'), '# Safe project');
      await fs.writeFile(path.join(root, 'unexpected.bin'), Buffer.from([0, 1, 2, 3]));
      const git = await commitFixture(root);
      await removeLooseObject(root, git, 'unexpected.bin');
      const snapshot = await snapshotRepo(root, git);
      assert.equal(snapshot.files.some(file => file.path === 'unexpected.bin'), false);
    });
  });

  it('skips very large unknown-extension files without reading them', async () => {
    await withFixture(async root => {
      await fs.writeFile(path.join(root, 'README.md'), '# Safe project');
      const unknownFile = await fs.open(path.join(root, 'large.opaque'), 'w');
      try {
        await unknownFile.truncate(16 * 1024 * 1024);
      } finally {
        await unknownFile.close();
      }
      const git = await commitFixture(root);
      await removeLooseObject(root, git, 'large.opaque');
      const snapshot = await snapshotRepo(root, git);
      assert.deepEqual(snapshot.files.map(file => file.path), ['README.md']);
    });
  });

  it('skips empty text blobs before enforcing the selected-file limit', async () => {
    await withFixture(async root => {
      const { config } = await import('../config.js');
      const fileLimit = Math.min(config.MAX_CONTEXT_FILES, MAX_REPOSITORY_TEXT_FILES);
      await fs.writeFile(path.join(root, 'README.md'), '# Safe project');
      for (let index = 1; index < fileLimit; index += 1) {
        await fs.writeFile(path.join(root, `content-${index}.md`), `content ${index}`);
      }
      await fs.writeFile(path.join(root, 'zz-empty.md'), '');

      const snapshot = await snapshotFixture(root);
      assert.equal(snapshot.files.length, fileLimit);
      assert.equal(snapshot.files.some(file => file.path === 'zz-empty.md'), false);
    });
  });

  it('fails closed when a recognized text file is not valid UTF-8', async () => {
    await withFixture(async root => {
      await fs.writeFile(path.join(root, 'README.md'), Buffer.from([0xff, 0xfe, 0xfd]));
      await assert.rejects(() => snapshotFixture(root), /unsupported repository text encoding/);
    });
  });

  it('binds snapshot content to the selected commit and excludes local modifications and untracked files', async () => {
    await withFixture(async root => {
      const readme = path.join(root, 'README.md');
      await fs.writeFile(readme, '# Committed');
      const git = await commitFixture(root);
      const selectedSha = (await git.revparse(['HEAD'])).trim();
      await fs.writeFile(readme, '# Modified!');
      await fs.writeFile(path.join(root, 'untracked.md'), '# Untracked content');

      const snapshot = await snapshotRepo(root, git);
      assert.equal(snapshot.commitSha, selectedSha);
      assert.deepEqual(snapshot.files.map(file => [file.path, file.content]), [
        ['README.md', '# Committed'],
      ]);
    });
  });

  it('ignores replacement refs when binding snapshot content and history', async () => {
    await withFixture(async root => {
      const readme = path.join(root, 'README.md');
      await fs.writeFile(readme, '# Base commit');
      const git = await commitFixture(root);
      const baseSha = (await git.revparse(['HEAD'])).trim();

      await fs.writeFile(readme, '# Selected commit');
      await git.add(['README.md']);
      await git.raw([
        '-c',
        'user.name=JackHammer Test',
        '-c',
        'user.email=jackhammer-tests@example.invalid',
        'commit',
        '-m',
        'selected commit',
      ]);
      const selectedSha = (await git.revparse(['HEAD'])).trim();

      await fs.writeFile(readme, '# Replacement commit');
      await git.add(['README.md']);
      const replacementTree = (await git.raw(['write-tree'])).trim();
      const replacementSha = (await git.raw([
        '-c',
        'user.name=JackHammer Test',
        '-c',
        'user.email=jackhammer-tests@example.invalid',
        'commit-tree',
        replacementTree,
        '-m',
        'replacement root',
      ])).trim();
      await git.raw(['replace', selectedSha, replacementSha]);

      const snapshot = await snapshotRepo(root, git);
      assert.equal(snapshot.commitSha, selectedSha);
      assert.equal(snapshot.files.find(file => file.path === 'README.md')?.content, '# Selected commit');
      assert.deepEqual(snapshot.recentChanges.split(/\r?\n/), [selectedSha, baseSha]);
    });
  });

  it('keeps content and history pinned when HEAD advances during snapshot creation', async () => {
    await withFixture(async root => {
      const readme = path.join(root, 'README.md');
      await fs.writeFile(readme, '# Selected commit');
      const git = await commitFixture(root);
      const selectedSha = (await git.revparse(['HEAD'])).trim();
      let advanced = false;
      const movingHeadGit = {
        revparse: (args: string[]) => git.revparse(args),
        raw: async (args: string[]) => {
          const output = await git.raw(args);
          if (args.includes('log') && !advanced) {
            advanced = true;
            await fs.writeFile(readme, '# Later commit');
            await git.add(['README.md']);
            await git.raw([
              '-c',
              'user.name=JackHammer Test',
              '-c',
              'user.email=jackhammer-tests@example.invalid',
              'commit',
              '-m',
              'advance fixture head',
            ]);
          }
          return output;
        },
      } as unknown as SimpleGit;

      const snapshot = await snapshotRepo(root, movingHeadGit);
      assert.equal(snapshot.commitSha, selectedSha);
      assert.equal(snapshot.recentChanges.split(/\r?\n/)[0], selectedSha);
      assert.equal(snapshot.files[0]?.content, '# Selected commit');
    });
  });

  it('rejects selected-commit blob bytes that do not match their object identity before a provider call', async () => {
    await withFixture(async root => {
      const readme = path.join(root, 'README.md');
      await fs.writeFile(readme, '# Committed');
      const git = await commitFixture(root);
      const objectId = (await git.revparse(['HEAD:README.md'])).trim();
      const objectPath = path.join(root, '.git', 'objects', objectId.slice(0, 2), objectId.slice(2));
      const replacement = Buffer.from('# Altered!!');
      await fs.chmod(objectPath, 0o666);
      await fs.writeFile(
        objectPath,
        deflateSync(Buffer.concat([Buffer.from(`blob ${replacement.length}\0`), replacement])),
      );

      const { createTasks } = await import('../openai.js');
      let providerCalls = 0;
      await assert.rejects(async () => {
        const snapshot = await snapshotRepo(root, git);
        await createTasks(snapshot, null, [], {
          responses: {
            create: async () => {
              providerCalls += 1;
              return { output_text: '{"tasks":[]}' };
            },
          },
        });
      }, /corrupt|identity is invalid|content length is invalid/i);
      assert.equal(providerCalls, 0);
    });
  });

  it('rejects oversized repository text before a provider call', async () => {
    await withFixture(async root => {
      await fs.writeFile(path.join(root, 'README.md'), '# Safe project');
      await fs.writeFile(path.join(root, 'large.ts'), 'x'.repeat(80_001));
      await assert.rejects(
        () => snapshotFixture(root),
        /per-file byte limit/,
      );
    });
  });

  it('stops when the repository source identity input is missing', async () => {
    await withFixture(async root => {
      await fs.writeFile(path.join(root, 'README.md'), '# Safe project');
      const missingGit = {
        revparse: async () => '',
        raw: async () => 'baseline',
      } as any;
      await assert.rejects(
        () => snapshotRepo(root, missingGit),
        /source identity is missing or unreadable/,
      );
    });
  });

  it('does not classify nested excluded files as repository context', async () => {
    await withFixture(async root => {
      await fs.mkdir(path.join(root, 'nested'));
      await fs.writeFile(path.join(root, 'nested', 'README.md'), '# Nested');
      await fs.writeFile(path.join(root, 'nested', '.env'), 'API_KEY=secret');
      const snapshot = await snapshotFixture(root);
      assert.equal(snapshot.files.some(file => file.path.includes('.env')), false);
    });
  });

  it('does not let nested ignore negation re-include hard-excluded paths', async () => {
    await withFixture(async root => {
      await fs.mkdir(path.join(root, 'nested'));
      await fs.writeFile(path.join(root, 'nested', '.gitignore'), 'secrets.txt\n!secrets.txt\n');
      await fs.writeFile(path.join(root, 'nested', 'secrets.txt'), 'not-for-context');
      await fs.writeFile(path.join(root, 'nested', 'README.md'), '# Safe nested docs');
      const snapshot = await snapshotFixture(root);
      assert.equal(snapshot.files.some(file => file.path.endsWith('secrets.txt')), false);
    });
  });

  it('rejects nested ignore files beyond the aggregate byte limit before provider invocation', async () => {
    await withFixture(async root => {
      await fs.writeFile(path.join(root, 'README.md'), '# Safe project');
      const ignoreContent = '# x\n'.repeat(Math.floor(MAX_GITIGNORE_BYTES / 4));
      const ignoreFileCount = Math.floor(
        MAX_GITIGNORE_TOTAL_BYTES / Buffer.byteLength(ignoreContent, 'utf8'),
      ) + 1;
      await fs.writeFile(path.join(root, '.gitignore'), ignoreContent);

      let directory = root;
      for (let index = 1; index < ignoreFileCount; index += 1) {
        directory = path.join(directory, `nested-${index}`);
        await fs.mkdir(directory);
        await fs.writeFile(path.join(directory, '.gitignore'), ignoreContent);
      }

      const { createTasks } = await import('../openai.js');
      let providerCalls = 0;
      await assert.rejects(async () => {
        const snapshot = await snapshotFixture(root);
        await createTasks(snapshot, null, [], {
          responses: {
            create: async () => {
              providerCalls += 1;
              return { output_text: '{"tasks":[]}' };
            },
          },
        });
      }, /aggregate byte limit/);
      assert.equal(providerCalls, 0);
    });
  });

  it('does not derive package hints from an ignored package.json', async () => {
    await withFixture(async root => {
      await fs.writeFile(path.join(root, '.gitignore'), 'package.json\n');
      await fs.writeFile(path.join(root, 'README.md'), '# Safe project');
      await fs.writeFile(path.join(root, 'package.json'), '{"name":"ignored"}');
      const snapshot = await snapshotFixture(root);
      assert.equal(snapshot.files.some(file => file.path === 'package.json'), false);
      assert.equal(snapshot.packageHints.some(hint => hint.startsWith('package.json:\n')), false);
    });
  });

  it('derives byte-bounded package hints from the validated snapshot files', async () => {
    await withFixture(async root => {
      await fs.writeFile(path.join(root, 'README.md'), `# Safe project\n${'é'.repeat(7_000)}`);
      const snapshot = await snapshotFixture(root);
      assert.equal(snapshot.packageHints.length, 1);
      assert.ok(Buffer.byteLength(snapshot.packageHints[0], 'utf8') <= 8_000);
      assert.match(snapshot.packageHints[0], /^README\.md:\n/);
      assert.match(snapshot.packageHints[0], /\[truncated\]$/);
    });
  });

  it('fails closed when a required ignore input is unreadable', async () => {
    await withFixture(async root => {
      await fs.writeFile(path.join(root, 'README.md'), '# Safe project');
      await fs.writeFile(path.join(root, '.gitignore'), Buffer.from([0xff, 0xfe]));
      await assert.rejects(
        () => snapshotFixture(root),
        /unsupported repository text encoding/,
      );
    });
  });

  itWithHandleVerifiedReads('detects replacement between path validation and opening', async () => {
    await withFixture(async root => {
      const file = path.join(root, 'input.md');
      const replacement = path.join(root, 'replacement.md');
      await fs.writeFile(file, 'original');
      await fs.writeFile(replacement, 'modified');
      await assert.rejects(
        () => readBoundedRepositoryFile(root, file, 100, async stage => {
          if (stage === 'after-path-check') {
            await fs.rm(file);
            await fs.rename(replacement, file);
          }
        }),
        /identity changed|symbolic link/i,
      );
    });
  });

  itWithHandleVerifiedReads('rejects a regular-file-to-FIFO replacement without blocking', async () => {
    await withFixture(async root => {
      const file = path.join(root, 'input.md');
      await fs.writeFile(file, 'original');
      const readerModule = new URL('../outbound-content.ts', import.meta.url).href;
      const childScript = `
        import { execFileSync } from 'node:child_process';
        import { rm } from 'node:fs/promises';
        import { readBoundedRepositoryFile } from ${JSON.stringify(readerModule)};
        const [root, file] = process.argv.slice(1, 3);
        try {
          await readBoundedRepositoryFile(root, file, 100, async stage => {
            if (stage === 'after-path-check') {
              await rm(file);
              execFileSync('mkfifo', [file]);
            }
          });
          process.exitCode = 1;
        } catch (error) {
          process.exitCode = String(error).includes('identity changed') ? 0 : 2;
        }
      `;
      await execFileAsync(
        process.execPath,
        ['--import', 'tsx', '--input-type=module', '-e', childScript, root, file],
        {
          cwd: process.cwd(),
          timeout: 5_000,
          windowsHide: true,
        },
      );
    });
  });

  itWithHandleVerifiedReads('detects growth after the bounded read', async () => {
    await withFixture(async root => {
      const file = path.join(root, 'input.md');
      await fs.writeFile(file, 'small');
      await assert.rejects(
        () => readBoundedRepositoryFile(root, file, 100, async stage => {
          if (stage === 'after-read') await fs.appendFile(file, 'growth');
        }),
        /identity changed while reading/,
      );
    });
  });

  itWithHandleVerifiedReads('closes opened handles after a post-open failure', async () => {
    await withFixture(async root => {
      const directory = path.join(root, 'nested');
      const file = path.join(directory, 'input.md');
      await fs.mkdir(directory);
      await fs.writeFile(file, 'safe content');

      const openedHandles = new Set<FileHandle>();
      const closeCalls = new Map<FileHandle, number>();
      await assert.rejects(
        () => readBoundedRepositoryFile(root, file, 100, async (stage, _filePath, _component, handle) => {
          if (handle && (stage === 'after-root-open'
            || stage === 'after-directory-open'
            || stage === 'after-open')) {
            openedHandles.add(handle);
            const close = handle.close.bind(handle);
            handle.close = async () => {
              await close();
              closeCalls.set(handle, (closeCalls.get(handle) ?? 0) + 1);
            };
          }
          if (stage === 'after-open') {
            throw new Error('injected post-open failure');
          }
        }),
        /injected post-open failure/,
      );

      assert.equal(openedHandles.size, 3);
      for (const handle of openedHandles) {
        assert.equal(closeCalls.get(handle), 1);
      }
    });
  });

  itWithHandleVerifiedReads('rejects a parent symlink swap-and-restore before reading or calling the provider', async () => {
    await withFixture(async root => {
      const parentDirectory = path.join(root, 'nested');
      const file = path.join(parentDirectory, 'README.md');
      const outsideRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jackhammer-outside-parent-'));
      const movedDirectory = path.join(outsideRoot, 'original-nested');
      await fs.mkdir(parentDirectory);
      await fs.writeFile(file, 'safe repository content');

      const { createTasks } = await import('../openai.js');
      let providerCalls = 0;
      let originalMoved = false;
      let linkInstalled = false;
      try {
        await assert.rejects(async () => {
          const buffer = await readBoundedRepositoryFile(root, file, 100, async (stage, _filePath, component) => {
            if (stage === 'after-path-check') {
              await fs.rename(parentDirectory, movedDirectory);
              originalMoved = true;
              await fs.symlink(movedDirectory, parentDirectory);
              linkInstalled = true;
            }
            if (stage === 'after-directory-open-attempt'
              && component === 'nested' && originalMoved && linkInstalled) {
              await fs.unlink(parentDirectory);
              linkInstalled = false;
              await fs.rename(movedDirectory, parentDirectory);
              originalMoved = false;
            }
            if (stage === 'after-open' && linkInstalled) {
              await fs.unlink(parentDirectory);
              linkInstalled = false;
              await fs.rename(movedDirectory, parentDirectory);
              originalMoved = false;
            }
          });
          await createTasks(snapshotWithReadContent(buffer.toString('utf8')), null, [], {
            responses: {
              create: async () => {
                providerCalls += 1;
                return { output_text: '{"tasks":[]}' };
              },
            },
          });
        }, /ELOOP|ENOTDIR|symbolic link/i);
        assert.equal(providerCalls, 0);
        assert.equal(await fs.readFile(file, 'utf8'), 'safe repository content');
      } finally {
        if (linkInstalled) await fs.unlink(parentDirectory);
        if (originalMoved) await fs.rename(movedDirectory, parentDirectory);
        await fs.rm(outsideRoot, { recursive: true, force: true });
      }
    });
  });

  it('keeps the path-based reader fail-closed on unsupported platforms', async context => {
    if (process.platform === 'linux') {
      context.skip('the descriptor-relative helper is supported on Linux');
      return;
    }
    await withFixture(async root => {
      const file = path.join(root, 'README.md');
      await fs.writeFile(file, '# Safe project');
      await assert.rejects(
        () => readBoundedRepositoryFile(root, file, 100),
        /descriptor-relative repository reads are unsupported on/,
      );
    });
  });

  it('reads the selected commit blob despite a Windows working-tree junction replacement', async context => {
    if (process.platform !== 'win32') {
      context.skip('Windows-specific junction qualification');
      return;
    }
    await withFixture(async root => {
      const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'jackhammer-outside-'));
      try {
        const readme = path.join(root, 'README.md');
        await fs.writeFile(readme, '# Committed content');
        await fs.writeFile(path.join(outside, 'README.md'), 'outside');
        const git = await commitFixture(root);
        await fs.rm(readme);
        try {
          await fs.symlink(outside, readme, 'junction');
        } catch (error) {
          if (typeof error === 'object' && error !== null && 'code' in error
            && (error.code === 'EPERM' || error.code === 'EACCES')) {
            context.skip('Windows junction creation requires privileges unavailable to this process');
            return;
          }
          throw error;
        }
        const snapshot = await snapshotRepo(root, git);
        assert.deepEqual(snapshot.files.map(file => file.content), ['# Committed content']);
      } finally {
        await fs.rm(outside, { recursive: true, force: true });
      }
    });
  });

  it('rejects missing bounded-read inputs', async () => {
    await withFixture(async root => {
      await assert.rejects(
        () => readBoundedRepositoryFile(root, path.join(root, 'missing.md'), 100),
        /ENOENT/,
      );
    });
  });
});
