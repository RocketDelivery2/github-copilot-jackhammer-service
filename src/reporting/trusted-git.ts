import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';

export const GIT_OPERATION_TIMEOUT_MS = 20_000;
export const GIT_OUTPUT_LIMIT_BYTES = 8 * 1024 * 1024;
const TERMINATION_GRACE_MS = 1_500;

export type GitResult = Readonly<{
  status: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  outputOverflow?: boolean;
  terminationConfirmed?: boolean;
}>;

export type GitRunner = (
  cwd: string,
  args: readonly string[],
  input?: Buffer,
  extraEnv?: Record<string, string>,
) => GitResult;

export type TrustedGitConfig = Readonly<{
  schemaVersion: 1;
  operatorPrincipal?: string;
  operatorUid?: number;
  gitExecutable: string;
  gitSha256: string;
  execPath: string;
  httpsHelper: string;
  httpsHelperSha256: string;
  credentialHelper: string;
  credentialHelperSha256: string;
  shellExecutable: string;
  shellSha256: string;
  tlsBackend: 'schannel' | 'openssl';
  caBundle?: string;
  caBundleSha256?: string;
  taskkillExecutable?: string;
  taskkillSha256?: string;
  sessionLauncher?: string;
  sessionLauncherSha256?: string;
}>;

export type GitRunnerFailureCode = 'GIT_TRUST_CONFIG_INVALID' | 'GIT_EXECUTABLE_UNTRUSTED';

export class TrustedGitError extends Error {
  constructor(readonly code: GitRunnerFailureCode, message: string) {
    super(message);
    this.name = 'TrustedGitError';
  }
}

export function trustedGitConfigPath(platform = process.platform): string {
  return platform === 'win32'
    ? 'C:\\ProgramData\\JackhammerCommander\\report-publisher-trust.json'
    : '/etc/jackhammer/report-publisher-trust.json';
}

export function loadTrustedGitConfig(configPath = trustedGitConfigPath()): TrustedGitConfig {
  let bytes: Buffer;
  try {
    const info = lstatSync(configPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 32 * 1024) {
      throw new Error('invalid config file');
    }
    if (process.platform !== 'win32' && (info.uid !== 0 || (info.mode & 0o022) !== 0)) {
      throw new Error('trust config ownership or mode is unsafe');
    }
    if (process.platform !== 'win32') {
      const parent = lstatSync(path.dirname(configPath));
      if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== 0 || (parent.mode & 0o022) !== 0) {
        throw new Error('trust config directory is unsafe');
      }
    }
    bytes = readFileSync(configPath);
  } catch {
    throw new TrustedGitError('GIT_TRUST_CONFIG_INVALID', 'Operator-controlled publisher trust configuration is unavailable or unsafe.');
  }
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new TrustedGitError('GIT_TRUST_CONFIG_INVALID', 'Operator-controlled publisher trust configuration is malformed.');
  }
  const config = validateTrustedGitConfig(value);
  if (!config) {
    throw new TrustedGitError('GIT_TRUST_CONFIG_INVALID', 'Operator-controlled publisher trust configuration is incomplete or invalid.');
  }
  return config;
}

export function validateTrustedGitConfig(value: unknown): TrustedGitConfig | null {
  if (typeof value !== 'object' || value === null) return null;
  const config = value as Record<string, unknown>;
  const allowedKeys = new Set([
    'schemaVersion', 'operatorPrincipal', 'operatorUid', 'gitExecutable', 'gitSha256', 'execPath', 'httpsHelper', 'httpsHelperSha256',
    'credentialHelper', 'credentialHelperSha256', 'shellExecutable', 'shellSha256', 'tlsBackend',
    'caBundle', 'caBundleSha256', 'taskkillExecutable', 'taskkillSha256', 'sessionLauncher', 'sessionLauncherSha256',
  ]);
  if (config.schemaVersion !== 1 || Object.keys(config).some(key => !allowedKeys.has(key))) return null;
  if (process.platform === 'win32') {
    if (typeof config.operatorPrincipal !== 'string' || config.operatorPrincipal.trim() === '' || config.operatorUid !== undefined) return null;
  } else if (!Number.isSafeInteger(config.operatorUid) || (config.operatorUid as number) < 0 || config.operatorPrincipal !== undefined) return null;
  const absolute = (item: unknown): item is string => typeof item === 'string' && path.isAbsolute(item);
  const digest = (item: unknown): item is string => typeof item === 'string' && /^[0-9a-f]{64}$/.test(item);
  if (!absolute(config.gitExecutable) || !digest(config.gitSha256)
      || !absolute(config.execPath) || !absolute(config.httpsHelper) || !digest(config.httpsHelperSha256)
      || !absolute(config.credentialHelper) || !digest(config.credentialHelperSha256)
      || !absolute(config.shellExecutable) || !digest(config.shellSha256)
      || (config.tlsBackend !== 'schannel' && config.tlsBackend !== 'openssl')) return null;
  if (config.tlsBackend === 'openssl'
      && (!absolute(config.caBundle) || !digest(config.caBundleSha256))) return null;
  if ((config.taskkillExecutable !== undefined || config.taskkillSha256 !== undefined)
      && (!absolute(config.taskkillExecutable) || !digest(config.taskkillSha256))) return null;
  if (process.platform === 'win32' && (!absolute(config.taskkillExecutable) || !digest(config.taskkillSha256))) return null;
  if (process.platform !== 'win32' && (!absolute(config.sessionLauncher) || !digest(config.sessionLauncherSha256))) return null;
  const helperRelative = path.relative(config.execPath as string, config.httpsHelper as string);
  if (helperRelative === '' || helperRelative === '..' || helperRelative.startsWith(`..${path.sep}`) || path.isAbsolute(helperRelative)) return null;
  const expectedHttpsHelper = process.platform === 'win32' ? 'git-remote-https.exe' : 'git-remote-https';
  if (path.basename(config.httpsHelper as string).toLowerCase() !== expectedHttpsHelper) return null;
  return config as unknown as TrustedGitConfig;
}

export function assertOperatorPrincipal(
  config: TrustedGitConfig,
  identity = process.platform === 'win32' ? userInfo().username : String(process.getuid?.() ?? ''),
): void {
  const allowed = process.platform === 'win32'
    ? config.operatorPrincipal !== undefined && identity.toLowerCase() === config.operatorPrincipal.toLowerCase()
    : config.operatorUid !== undefined && identity === String(config.operatorUid);
  if (!allowed) throw new TrustedGitError('GIT_TRUST_CONFIG_INVALID', 'Current operating-system principal is not the configured publisher operator.');
}

export function assertTrustedGitInstallation(config: TrustedGitConfig): void {
  verifyDirectoryIdentity(config.execPath);
  verifyFileIdentity(config.gitExecutable, config.gitSha256);
  verifyFileIdentity(config.httpsHelper, config.httpsHelperSha256);
  verifyFileIdentity(config.credentialHelper, config.credentialHelperSha256);
  verifyFileIdentity(config.shellExecutable, config.shellSha256);
  if (config.caBundle && config.caBundleSha256) verifyFileIdentity(config.caBundle, config.caBundleSha256);
  if (config.taskkillExecutable && config.taskkillSha256) verifyFileIdentity(config.taskkillExecutable, config.taskkillSha256);
  if (config.sessionLauncher && config.sessionLauncherSha256) verifyFileIdentity(config.sessionLauncher, config.sessionLauncherSha256);
  helperName(config.credentialHelper);
}

export function createTrustedGitRunner(config: TrustedGitConfig): GitRunner {
  return (cwd, args, input, extraEnv) => {
    try {
      assertTrustedGitInstallation(config);
    } catch {
      return { status: 1, stdout: '', stderr: 'Trusted Git installation verification failed.', terminationConfirmed: true };
    }

    const emptyGlobalConfig = path.join(cwd, '.jackhammer-empty-global-config');
    try {
      // The publisher's scratch directory is the only Git working area. This empty file
      // prevents user/global configuration from participating in Git's config stack.
      writeFileSync(emptyGlobalConfig, '', { flag: 'w', mode: 0o600 });
    } catch {
      return { status: 1, stdout: '', stderr: 'Could not isolate Git configuration.', terminationConfirmed: true };
    }
    const env = buildIsolatedGitEnvironment(config, cwd, extraEnv);
    let enforced: string[];
    try {
      enforced = buildGitTransportOverrides(config);
    } catch {
      return { status: 1, stdout: '', stderr: 'Git credential helper policy is invalid.', terminationConfirmed: true };
    }
    return runBoundedProcess({
      executable: config.gitExecutable,
      args: [...enforced, ...args],
      cwd,
      env,
      input,
      sessionLauncher: config.sessionLauncher,
      taskkillExecutable: config.taskkillExecutable,
      taskkillSha256: config.taskkillSha256,
    });
  };
}

export function runBoundedProcess(options: {
  executable: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  input?: Buffer;
  timeoutMs?: number;
  outputLimitBytes?: number;
  sessionLauncher?: string;
  taskkillExecutable?: string;
  taskkillSha256?: string;
}): GitResult {
  const executable = options.sessionLauncher ?? options.executable;
  const args = options.sessionLauncher ? [options.executable, ...options.args] : [...options.args];
  const result = spawnSync(executable, args, {
    cwd: options.cwd,
    encoding: 'buffer',
    env: options.env,
    input: options.input,
    timeout: options.timeoutMs ?? GIT_OPERATION_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: options.outputLimitBytes ?? GIT_OUTPUT_LIMIT_BYTES,
    windowsHide: true,
  });
  const errorCode = (result.error as NodeJS.ErrnoException | undefined)?.code;
  const timedOut = errorCode === 'ETIMEDOUT';
  const outputOverflow = errorCode === 'ENOBUFS';
  let terminationConfirmed = !timedOut && !outputOverflow;
  if ((timedOut || outputOverflow) && result.pid) {
    terminationConfirmed = terminateProcessTree(result.pid, {
      taskkillExecutable: options.taskkillExecutable,
      taskkillSha256: options.taskkillSha256,
      sessionLauncher: options.sessionLauncher,
    });
  }
  return {
    status: result.status ?? 1,
    stdout: decode(result.stdout, options.outputLimitBytes ?? GIT_OUTPUT_LIMIT_BYTES),
    stderr: decode(result.stderr, options.outputLimitBytes ?? GIT_OUTPUT_LIMIT_BYTES),
    ...(timedOut ? { timedOut: true } : {}),
    ...(outputOverflow ? { outputOverflow: true } : {}),
    terminationConfirmed,
  };
}

export function buildGitTransportOverrides(config: TrustedGitConfig): string[] {
  const enforced = [
      '-c', 'http.sslVerify=true',
      '-c', 'http.followRedirects=false',
      '-c', 'http.proxy=',
      '-c', 'http.extraHeader=',
      '-c', 'credential.useHttpPath=true',
      '-c', `credential.helper=${helperName(config.credentialHelper)}`,
      '-c', 'remote.origin.mirror=false',
      '-c', 'push.followTags=false',
      '-c', 'push.recurseSubmodules=no',
      '-c', 'protocol.allow=never',
      '-c', 'protocol.https.allow=always',
  ];
  if (config.tlsBackend === 'schannel') enforced.push('-c', 'http.sslBackend=schannel');
  else enforced.push('-c', 'http.sslBackend=openssl', '-c', `http.sslCAInfo=${config.caBundle}`);
  return enforced;
}

export function verifyFileIdentity(filePath: string, expectedSha256: string): void {
  let info;
  try {
    info = lstatSync(filePath);
  } catch {
    throw new TrustedGitError('GIT_EXECUTABLE_UNTRUSTED', 'Trusted executable is unavailable.');
  }
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new TrustedGitError('GIT_EXECUTABLE_UNTRUSTED', 'Trusted executable path is not a regular file.');
  }
  const realPath = realpathSync.native(filePath);
  const normalizedPath = process.platform === 'win32' ? path.resolve(filePath).toLowerCase() : path.resolve(filePath);
  const normalizedRealPath = process.platform === 'win32' ? realPath.toLowerCase() : realPath;
  if (normalizedPath !== normalizedRealPath) {
    throw new TrustedGitError('GIT_EXECUTABLE_UNTRUSTED', 'Trusted executable path resolves through an alias.');
  }
  // Hash the operator-pinned program image before every invocation. The
  // installation directories still require OS-enforced write protection to
  // close the check-to-exec replacement race.
  const fd = openSync(filePath, 'r');
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(64 * 1024);
  try {
    let bytesRead: number;
    while ((bytesRead = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    closeSync(fd);
  }
  const after = lstatSync(filePath);
  if (after.size !== info.size || after.ino !== info.ino || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs) {
    throw new TrustedGitError('GIT_EXECUTABLE_UNTRUSTED', 'Trusted executable changed while its identity was checked.');
  }
  const actual = hash.digest('hex');
  if (actual !== expectedSha256) {
    throw new TrustedGitError('GIT_EXECUTABLE_UNTRUSTED', 'Trusted executable identity did not match operator configuration.');
  }
}

export function buildIsolatedGitEnvironment(config: TrustedGitConfig, cwd: string, extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: path.join(cwd, '.jackhammer-empty-global-config'),
    GIT_TERMINAL_PROMPT: '0',
    GIT_EXEC_PATH: config.execPath,
    HOME: cwd,
    USERPROFILE: cwd,
    XDG_CONFIG_HOME: cwd,
    SHELL: config.shellExecutable,
    PATH: [path.dirname(config.gitExecutable), config.execPath, path.dirname(config.credentialHelper), path.dirname(config.shellExecutable)].join(path.delimiter),
  };
  if (config.tlsBackend === 'openssl' && config.caBundle) env.GIT_SSL_CAINFO = config.caBundle;
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (key === 'GIT_INDEX_FILE') env[key] = value;
    }
  }
  return env;
}

function verifyDirectoryIdentity(directoryPath: string): void {
  let info;
  try {
    info = lstatSync(directoryPath);
  } catch {
    throw new TrustedGitError('GIT_EXECUTABLE_UNTRUSTED', 'Trusted Git helper directory is unavailable.');
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new TrustedGitError('GIT_EXECUTABLE_UNTRUSTED', 'Trusted Git helper directory is not a regular directory.');
  }
  const realPath = realpathSync.native(directoryPath);
  const expected = process.platform === 'win32' ? path.resolve(directoryPath).toLowerCase() : path.resolve(directoryPath);
  const actual = process.platform === 'win32' ? realPath.toLowerCase() : realPath;
  if (expected !== actual) throw new TrustedGitError('GIT_EXECUTABLE_UNTRUSTED', 'Trusted Git helper directory resolves through an alias.');
}

function helperName(filePath: string): string {
  const base = path.basename(filePath).replace(/\.(exe|cmd|bat)$/i, '');
  const prefix = 'git-credential-';
  const name = base.toLowerCase().startsWith(prefix) ? base.slice(prefix.length) : '';
  if (!/^[A-Za-z0-9-]{1,40}$/.test(name)) {
    throw new TrustedGitError('GIT_TRUST_CONFIG_INVALID', 'Credential helper must use a fixed git-credential-<name> executable.');
  }
  return name;
}

function decode(value: Buffer | null | undefined, maxBytes = GIT_OUTPUT_LIMIT_BYTES): string {
  return value?.subarray(0, maxBytes).toString('utf8') ?? '';
}

function terminateProcessTree(pid: number, config: Pick<TrustedGitConfig, 'taskkillExecutable' | 'taskkillSha256' | 'sessionLauncher'>): boolean {
  if (process.platform === 'win32') {
    if (!config.taskkillExecutable || !config.taskkillSha256) return false;
    try {
      verifyFileIdentity(config.taskkillExecutable, config.taskkillSha256);
    } catch {
      return false;
    }
    const killed = spawnSync(config.taskkillExecutable, ['/PID', String(pid), '/T', '/F'], {
      encoding: 'utf8', timeout: TERMINATION_GRACE_MS, windowsHide: true, maxBuffer: 64 * 1024,
      env: {},
    });
    return killed.status === 0;
  }
  if (!config.sessionLauncher) return false;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
  const waitBuffer = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const deadline = Date.now() + TERMINATION_GRACE_MS;
  while (Date.now() < deadline) {
    try {
      process.kill(-pid, 0);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
    Atomics.wait(waitBuffer, 0, 0, 25);
  }
  return false;
}
