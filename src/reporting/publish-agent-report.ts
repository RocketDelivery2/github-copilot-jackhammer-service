import { lstat, open, mkdtemp, rm } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { rootCertificates } from 'node:tls';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  escapeTerminalText,
  isReportAgent,
  MAX_REPORT_PAYLOAD_BYTES,
  prepareAgentReport,
  redactUntrustedText,
  ReportDocumentError,
  type PreparedAgentReport,
  type ReportAgent,
} from './report-document.js';
import {
  inspectAgentReportPublicationState,
  publishAgentReportCore,
  type PublicationSnapshot,
  type PublishFailure,
  type PublishResult,
} from './publish-agent-report-core.js';
import { assertOperatorPrincipal, assertTrustedGitInstallation, createTrustedGitRunner, loadTrustedGitConfig, type GitRunner } from './trusted-git.js';

export const PUBLISHER_REPOSITORY = 'RocketDelivery2/github-copilot-jackhammer-service';
export const PUBLISHER_REPOSITORY_ID = 1236481916;
export const PUBLISHER_CANONICAL_REMOTE = `https://github.com/${PUBLISHER_REPOSITORY}.git`;
const GITHUB_REPOSITORY_API = `https://api.github.com/repos/${PUBLISHER_REPOSITORY}`;

export type RepositoryMetadataFetcher = typeof fetch;
export type CapturedReport = Readonly<{
  bytes: Uint8Array;
  unchanged: () => Promise<boolean>;
}>;

export type PublicationPrompt = Readonly<{
  agent: ReportAgent;
  taskId: string;
  file: string;
  prepared: PreparedAgentReport;
  snapshot: PublicationSnapshot;
  revisionRequired: boolean;
  confirmation: string;
}>;

export type PublisherEntrypointDependencies = {
  interactive: boolean;
  verifyDestination: () => Promise<PublishFailure | { ok: true }>;
  readReport: (file: string) => Promise<CapturedReport>;
  inspect: (agent: ReportAgent, taskId: string, utc: string) => Promise<PublishFailure | { ok: true; snapshot: PublicationSnapshot }>;
  confirm: (prompt: PublicationPrompt) => Promise<string>;
  publish: (agent: ReportAgent, taskId: string, prepared: PreparedAgentReport, snapshot: PublicationSnapshot, revisionApproved: boolean) => Promise<PublishResult>;
};

export async function validateProductionDestination(
  fetcher?: RepositoryMetadataFetcher,
): Promise<PublishFailure | { ok: true }> {
  let metadata: unknown;
  try {
    if (fetcher) {
      const response = await fetcher(GITHUB_REPOSITORY_API, {
        method: 'GET',
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'jackhammer-agent-report-publisher' },
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
      if (!response.ok) return failure('DESTINATION_UNVERIFIED', 'GitHub did not confirm the destination repository identity.');
      metadata = await response.json();
    } else {
      metadata = await requestRepositoryMetadataDirectly();
    }
  } catch {
    return failure('DESTINATION_UNVERIFIED', 'Could not verify the GitHub repository identity.');
  }
  if (typeof metadata !== 'object' || metadata === null
      || !('id' in metadata) || metadata.id !== PUBLISHER_REPOSITORY_ID
      || !('full_name' in metadata) || metadata.full_name !== PUBLISHER_REPOSITORY) {
    return failure('DESTINATION_MISMATCH', 'GitHub repository identity does not match the approved publisher destination.');
  }
  return { ok: true };
}

export async function runPublisherEntrypoint(
  args: Readonly<{ agent: string; taskId: string; file: string }>,
  dependencies: PublisherEntrypointDependencies,
): Promise<PublishResult> {
  if (!isReportAgent(args.agent)) return failure('AGENT_NOT_ALLOWED', 'Agent must be one of claude, codex, grok, copilot.');
  if (!args.taskId || !args.file) return failure('REPORT_INVALID', 'Both --task-id and --file are required.');
  if (!dependencies.interactive) return failure('SUPERVISION_REQUIRED', 'Publication is restricted to supervised operator invocation.');

  const destination = await dependencies.verifyDestination();
  if (!destination.ok) return destination;

  let capture: CapturedReport;
  let prepared: PreparedAgentReport;
  try {
    capture = await dependencies.readReport(args.file);
    prepared = prepareAgentReport(capture.bytes, args.agent, args.taskId);
  } catch (error) {
    return documentFailure(error);
  }

  const inspected = await dependencies.inspect(args.agent, args.taskId, prepared.fields.UTC);
  if (!inspected.ok) return inspected;
  const revisionRequired = inspected.snapshot.taskAlreadyPublished;
  const prompt: PublicationPrompt = {
    agent: args.agent,
    taskId: args.taskId,
    file: args.file,
    prepared,
    snapshot: inspected.snapshot,
    revisionRequired,
    confirmation: publicationConfirmation(args.agent, args.taskId, prepared, inspected.snapshot, revisionRequired),
  };
  let answer: string;
  try {
    answer = await dependencies.confirm(prompt);
  } catch {
    return failure('OPERATOR_CONFIRMATION_REQUIRED', 'Operator review was cancelled or could not be completed.');
  }
  if (!isPublicationConfirmation(true, answer, prompt)) {
    return failure('OPERATOR_CONFIRMATION_REQUIRED', 'Operator confirmation did not match the displayed publication identity and payload.');
  }

  const destinationAfterReview = await dependencies.verifyDestination();
  if (!destinationAfterReview.ok) return destinationAfterReview;

  // Check file metadata only. The captured bytes are never reread after confirmation.
  let unchanged = false;
  try {
    unchanged = await capture.unchanged();
  } catch {
    unchanged = false;
  }
  if (!unchanged) return failure('SOURCE_CHANGED', 'Selected report file changed after capture; publication was rejected.');

  return dependencies.publish(args.agent, args.taskId, prepared, inspected.snapshot, revisionRequired);
}

export function publicationConfirmation(
  agent: ReportAgent,
  taskId: string,
  prepared: PreparedAgentReport,
  snapshot: PublicationSnapshot,
  revisionRequired: boolean,
): string {
  const action = revisionRequired ? 'PUBLISH-REVISION' : 'PUBLISH';
  return `${action} ${PUBLISHER_REPOSITORY_ID} ${agent} ${taskId} ${prepared.fields.UTC} ${prepared.sha256} ${snapshot.mainSha} ${snapshot.reportBranchSha ?? 'ABSENT'}`;
}

export function isPublicationConfirmation(interactive: boolean, answer: string, prompt: PublicationPrompt): boolean {
  // This exact phrase binds the UI acknowledgement to captured bytes and state;
  // it is not an identity factor and does not authenticate a human operator.
  return interactive && answer.trim() === prompt.confirmation;
}

export function renderPublicationPrompt(prompt: PublicationPrompt): string {
  const fields = prompt.prepared.fields;
  return [
    'SUPERVISED OPERATOR REVIEW (TTY is not authentication)',
    `Selected file: ${escapeTerminalText(path.resolve(prompt.file))}`,
    `Repository: ${PUBLISHER_REPOSITORY} (ID ${PUBLISHER_REPOSITORY_ID})`,
    `Agent claim: ${fields.AGENT}`,
    `Task ID: ${fields.TASK_ID}`,
    `UTC: ${fields.UTC}`,
    `Revision status: ${prompt.revisionRequired ? 'EXISTING TASK ID — DISTINCT REVISION APPROVAL REQUIRED' : 'NEW TASK ID'}`,
    `Payload bytes: ${prompt.prepared.byteLength}`,
    `SHA-256: ${prompt.prepared.sha256}`,
    `Report branch observed: ${reportBranchForPrompt(prompt.agent)} @ ${prompt.snapshot.reportBranchSha ?? 'ABSENT'}`,
    `Main observed: ${prompt.snapshot.mainSha}`,
    'Captured payload follows as escaped text; each literal newline is shown as \\n.',
    escapeTerminalText(prompt.prepared.text),
    'End captured payload.',
    `Type exactly: ${prompt.confirmation}`,
  ].join('\n');
}

export async function captureReportOnce(file: string): Promise<CapturedReport> {
  const absoluteFile = path.resolve(file);
  let pathStat;
  try {
    pathStat = await lstat(absoluteFile);
  } catch {
    throw new ReportDocumentError('REPORT_INVALID', 'Selected report file could not be opened.');
  }
  if (!pathStat.isFile() || pathStat.isSymbolicLink()) {
    throw new ReportDocumentError('REPORT_INVALID', 'Selected report must be a regular file, not a symbolic link.');
  }
  const handle = await open(absoluteFile, 'r');
  let originalStat;
  let bytes: Buffer;
  try {
    originalStat = await handle.stat();
    if (!originalStat.isFile() || !sameFileIdentity(fileIdentity(pathStat), fileIdentity(originalStat))) {
      throw new ReportDocumentError('REPORT_INVALID', 'Selected report changed while it was being opened.');
    }
    const limit = MAX_REPORT_PAYLOAD_BYTES;
    const chunks: Buffer[] = [];
    let total = 0;
    const chunk = Buffer.alloc(16 * 1024);
    while (true) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, limit + 1 - total), null);
      if (bytesRead === 0) break;
      chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
      total += bytesRead;
      if (total > limit) throw new ReportDocumentError('REPORT_TOO_LARGE', 'Report exceeds the configured payload limit.');
    }
    bytes = Buffer.concat(chunks, total);
  } finally {
    await handle.close();
  }
  const identity = fileIdentity(originalStat);
  return {
    bytes,
    unchanged: async () => {
      try {
        const current = await lstat(absoluteFile);
        if (!current.isFile() || current.isSymbolicLink()) return false;
        return sameFileIdentity(identity, fileIdentity(current));
      } catch {
        return false;
      }
    },
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      agent: { type: 'string' },
      'task-id': { type: 'string' },
      file: { type: 'string' },
    },
    strict: true,
  });
  if (!values.agent || !values['task-id'] || !values.file) {
    emit(failure('REPORT_INVALID', 'Both --agent, --task-id and --file are required.'));
    return;
  }

  let runner: GitRunner;
  try {
    const trustConfig = loadTrustedGitConfig();
    assertOperatorPrincipal(trustConfig);
    assertTrustedGitInstallation(trustConfig);
    runner = createTrustedGitRunner(trustConfig);
  } catch (error) {
    emit(failure('GIT_TRUST_CONFIG_INVALID', error instanceof Error ? error.message : 'Publisher trust configuration is unavailable.'));
    return;
  }
  const scratchRoot = await mkdtemp(path.join(tmpdir(), 'jh-agent-report-review-'));
  const dependencies: PublisherEntrypointDependencies = {
    interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
    verifyDestination: validateProductionDestination,
    readReport: captureReportOnce,
    inspect: async (agent, taskId, utc) => inspectAgentReportPublicationState({
      agent, taskId, utc, remoteUrl: PUBLISHER_CANONICAL_REMOTE, scratchDir: path.join(scratchRoot, 'inspect'), gitRunner: runner,
    }),
    confirm: async prompt => {
      const ui = createInterface({ input: process.stdin, output: process.stdout });
      try {
        process.stdout.write(`\n${renderPublicationPrompt(prompt)}\n`);
        return await ui.question('Confirmation: ');
      } finally {
        ui.close();
      }
    },
    publish: async (agent, taskId, prepared, snapshot, revisionApproved) => {
      const scratchDir = path.join(scratchRoot, 'publish');
      return publishAgentReportCore({
        agent,
        taskId,
        reportUtf8: prepared.text,
        preparedReport: prepared,
        remoteUrl: PUBLISHER_CANONICAL_REMOTE,
        scratchDir,
        gitRunner: runner,
        expectedSnapshot: snapshot,
        revisionApproved,
      });
    },
  };
  try {
    const result = await runPublisherEntrypoint(
      { agent: values.agent, taskId: values['task-id'], file: values.file },
      dependencies,
    );
    emit(result);
  } finally {
    await rm(scratchRoot, { recursive: true, force: true });
  }
}

function fileIdentity(stat: { dev: number | bigint; ino: number | bigint; size: number | bigint; mtimeMs: number; ctimeMs: number }): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

function sameFileIdentity(left: string, right: string): boolean {
  return left === right;
}

function requestRepositoryMetadataDirectly(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(GITHUB_REPOSITORY_API, {
      method: 'GET',
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'jackhammer-agent-report-publisher' },
      agent: false,
      ca: [...rootCertificates],
      rejectUnauthorized: true,
      timeout: 10_000,
    }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error('GitHub repository metadata request failed.'));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      response.on('data', (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += bytes.byteLength;
        if (total > 64 * 1024) {
          request.destroy(new Error('GitHub repository metadata response exceeded its size limit.'));
          return;
        }
        chunks.push(bytes);
      });
      response.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new Error('GitHub repository metadata response was invalid.'));
        }
      });
    });
    request.on('timeout', () => request.destroy(new Error('GitHub repository metadata request timed out.')));
    request.on('error', reject);
    request.end();
  });
}

function reportBranchForPrompt(agent: ReportAgent): string {
  return `jh-agent-report-${agent}`;
}

function failure(code: string, message: string): PublishFailure {
  return { ok: false, code, message: redactUntrustedText(message) };
}

function documentFailure(error: unknown): PublishFailure {
  if (error instanceof ReportDocumentError) return failure(error.code, error.message);
  return failure('REPORT_INVALID', 'Report could not be read or validated.');
}

function emit(result: PublishResult | PublishFailure): void {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.ok) process.exitCode = 1;
}

const invokedDirectly = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main().catch(() => {
    emit(failure('PUBLISH_FAILED', 'Publisher failed before completing safely.'));
  });
}
