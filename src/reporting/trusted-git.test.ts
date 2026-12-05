import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildGitTransportOverrides,
  buildIsolatedGitEnvironment,
  assertOperatorPrincipal,
  runBoundedProcess,
  validateTrustedGitConfig,
  verifyFileIdentity,
  type TrustedGitConfig,
} from './trusted-git.js';

function sha(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'jh-trusted-git-'));
  const helper = path.join(root, `git-remote-https${process.platform === 'win32' ? '.exe' : ''}`);
  const credential = path.join(root, `git-credential-test${process.platform === 'win32' ? '.exe' : ''}`);
  const ca = path.join(root, 'ca-bundle.pem');
  await writeFile(helper, 'synthetic helper fixture', 'utf8');
  await writeFile(credential, 'synthetic credential helper fixture', 'utf8');
  await writeFile(ca, 'synthetic CA fixture', 'utf8');
  const config: TrustedGitConfig = {
    schemaVersion: 1,
    ...(process.platform === 'win32' ? { operatorPrincipal: 'operator-test' } : { operatorUid: process.getuid?.() ?? 0 }),
    gitExecutable: process.execPath,
    gitSha256: sha(readFileSync(process.execPath)),
    execPath: root,
    httpsHelper: helper,
    httpsHelperSha256: sha(readFileSync(helper)),
    credentialHelper: credential,
    credentialHelperSha256: sha(readFileSync(credential)),
    shellExecutable: process.execPath,
    shellSha256: sha(readFileSync(process.execPath)),
    tlsBackend: 'openssl',
    caBundle: ca,
    caBundleSha256: sha(readFileSync(ca)),
    ...(process.platform === 'win32'
      ? { taskkillExecutable: path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), taskkillSha256: 'a'.repeat(64) }
      : { sessionLauncher: '/usr/bin/setsid', sessionLauncherSha256: 'b'.repeat(64) }),
  };
  return { root, config, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('requires an absolute pinned Git image and a strict operator trust schema', async () => {
  const { config, cleanup } = await fixture();
  try {
    assert.deepEqual(validateTrustedGitConfig(config), config);
    assert.equal(validateTrustedGitConfig({ ...config, gitExecutable: 'git' }), null);
    assert.equal(validateTrustedGitConfig({ ...config, unrecognized: 'ignored?' }), null);
    assert.equal(validateTrustedGitConfig({ ...config, schemaVersion: 99 }), null);
    assert.equal(validateTrustedGitConfig({ ...config, operatorPrincipal: 'fake-agent', operatorUid: 4 }), null);
    assert.throws(() => verifyFileIdentity(config.gitExecutable, '0'.repeat(64)), /identity/);
    assert.doesNotThrow(() => verifyFileIdentity(config.gitExecutable, config.gitSha256));
  } finally {
    await cleanup();
  }
});

test('binds invocation to an OS principal independent of terminal input and environment variables', async () => {
  const { config, cleanup } = await fixture();
  try {
    const permitted = process.platform === 'win32' ? 'operator-test' : String(process.getuid?.() ?? 0);
    assert.doesNotThrow(() => assertOperatorPrincipal(config, permitted));
    assert.throws(() => assertOperatorPrincipal(config, `${permitted}-agent`), /operating-system principal/);
  } finally {
    await cleanup();
  }
});

test('rejects substituted helpers and disallows unapproved credential helper names', async () => {
  const { root, config, cleanup } = await fixture();
  try {
    assert.throws(() => verifyFileIdentity(config.gitExecutable, '0'.repeat(64)), /identity/);
    const wrongHelper = path.join(root, 'credential-helper.exe');
    await writeFile(wrongHelper, 'not a git credential helper', 'utf8');
    const invalid = { ...config, credentialHelper: wrongHelper, credentialHelperSha256: sha(readFileSync(wrongHelper)) };
    assert.throws(() => buildGitTransportOverrides(invalid), /fixed git-credential/);
  } finally {
    await cleanup();
  }
});

test('drops inherited Git, proxy, askpass, and path settings from the child environment', async () => {
  const { root, config, cleanup } = await fixture();
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries({
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.https://evil.example/.insteadOf', GIT_ASKPASS: 'evil-askpass',
    HTTPS_PROXY: 'http://proxy.invalid', PATH: 'hostile-path',
  })) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  try {
    const env = buildIsolatedGitEnvironment(config, root, { GIT_INDEX_FILE: path.join(root, 'publish.index'), GIT_CONFIG_VALUE_0: 'https://github.com/' });
    assert.equal(env.GIT_CONFIG_COUNT, undefined);
    assert.equal(env.GIT_CONFIG_KEY_0, undefined);
    assert.equal(env.GIT_CONFIG_VALUE_0, undefined);
    assert.equal(env.GIT_ASKPASS, undefined);
    assert.equal(env.HTTPS_PROXY, undefined);
    assert.equal(env.PATH?.includes('hostile-path'), false);
    assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
    assert.equal(env.GIT_INDEX_FILE, path.join(root, 'publish.index'));
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await cleanup();
  }
});

test('forces TLS verification, no redirects, no proxies or arbitrary headers, and HTTPS-only transport', async () => {
  const { config, cleanup } = await fixture();
  try {
    const args = buildGitTransportOverrides(config).join(' ');
    assert.match(args, /http\.sslVerify=true/);
    assert.match(args, /http\.followRedirects=false/);
    assert.match(args, /http\.proxy=/);
    assert.match(args, /http\.extraHeader=/);
    assert.match(args, /protocol\.allow=never/);
    assert.match(args, /protocol\.https\.allow=always/);
    assert.match(args, /credential\.helper=test/);
    assert.match(args, /http\.sslBackend=openssl/);
  } finally {
    await cleanup();
  }
});

test('bounds a stalled process and output, and reports an unconfirmed process-tree stop', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'jh-process-bounds-'));
  try {
    const timeout = runBoundedProcess({
      executable: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 10000)'],
      cwd: root,
      env: {},
      timeoutMs: 150,
      outputLimitBytes: 1024,
      ...(process.platform === 'win32' ? {} : { sessionLauncher: '/usr/bin/setsid' }),
    });
    assert.equal(timeout.timedOut, true);
    assert.equal(timeout.status, 1);
    if (process.platform === 'win32') assert.equal(timeout.terminationConfirmed, false);

    const overflow = runBoundedProcess({
      executable: process.execPath,
      args: ['-e', 'process.stdout.write("x".repeat(100000))'],
      cwd: root,
      env: {},
      timeoutMs: 5_000,
      outputLimitBytes: 1024,
      ...(process.platform === 'win32' ? {} : { sessionLauncher: '/usr/bin/setsid' }),
    });
    assert.equal(overflow.outputOverflow, true);
    assert.equal(overflow.stdout.length <= 1024, true);

    const failedTermination = runBoundedProcess({
      executable: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 10000)'],
      cwd: root,
      env: {},
      timeoutMs: 150,
      outputLimitBytes: 1024,
      ...(process.platform === 'win32' ? {} : { sessionLauncher: undefined }),
    });
    assert.equal(failedTermination.timedOut, true);
    assert.equal(failedTermination.terminationConfirmed, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('kills Linux child descendants through the pinned process group launcher', { skip: process.platform === 'win32' || !existsSync('/usr/bin/setsid') }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'jh-process-tree-'));
  const pidFile = path.join(root, 'child.pid');
  const parentProgram = [
    'const fs=require("node:fs");',
    'const {spawn}=require("node:child_process");',
    `const child=spawn(process.execPath,["-e","setTimeout(()=>{},10000)"],{stdio:"ignore"});`,
    `fs.writeFileSync(${JSON.stringify(pidFile)},String(child.pid));`,
    'setTimeout(()=>{},10000);',
  ].join('');
  try {
    const result = runBoundedProcess({
      executable: process.execPath,
      args: ['-e', parentProgram],
      cwd: root,
      env: {},
      timeoutMs: 1_500,
      outputLimitBytes: 1024,
      sessionLauncher: '/usr/bin/setsid',
    });
    assert.equal(result.timedOut, true);
    assert.equal(result.terminationConfirmed, true);
    const childPid = Number(readFileSync(pidFile, 'utf8'));
    assert.ok(Number.isSafeInteger(childPid) && childPid > 0);
    assert.throws(() => process.kill(childPid, 0));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
