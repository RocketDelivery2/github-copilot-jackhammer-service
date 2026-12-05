import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  decodeReportUtf8,
  isReportAgent,
  parseAgentReport,
  redactUntrustedText,
  ReportDocumentError,
  type ReportAgent,
} from './report-document.js';
import { publishAgentReportCore, type PublishFailure, type PublishResult } from './publish-agent-report-core.js';

export const PUBLISHER_REPOSITORY = 'RocketDelivery2/github-copilot-jackhammer-service';
export const PUBLISHER_REPOSITORY_ID = 1236481916;
export const PUBLISHER_CANONICAL_REMOTE = `https://github.com/${PUBLISHER_REPOSITORY}.git`;
const GITHUB_REPOSITORY_API = `https://api.github.com/repos/${PUBLISHER_REPOSITORY}`;

export type RepositoryMetadataFetcher = typeof fetch;

export async function validateProductionDestination(
  cwd: string,
  fetcher: RepositoryMetadataFetcher = fetch,
): Promise<PublishFailure | { ok: true }> {
  const fetchUrls = effectiveRemoteUrls(cwd, ['remote', 'get-url', '--all', 'origin']);
  const pushUrls = effectiveRemoteUrls(cwd, ['remote', 'get-url', '--push', '--all', 'origin']);
  if (!fetchUrls || !pushUrls
      || fetchUrls.length !== 1 || pushUrls.length !== 1
      || fetchUrls[0] !== PUBLISHER_CANONICAL_REMOTE
      || pushUrls[0] !== PUBLISHER_CANONICAL_REMOTE) {
    return failure('DESTINATION_UNSAFE', 'Origin fetch and push destinations must both resolve to the canonical HTTPS repository.');
  }

  let response: Response;
  try {
    response = await fetcher(GITHUB_REPOSITORY_API, {
      method: 'GET',
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'jackhammer-agent-report-publisher' },
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
  } catch {
    return failure('DESTINATION_UNVERIFIED', 'Could not verify the GitHub repository identity.');
  }
  if (!response.ok) {
    return failure('DESTINATION_UNVERIFIED', 'GitHub did not confirm the destination repository identity.');
  }
  let metadata: unknown;
  try {
    metadata = await response.json();
  } catch {
    return failure('DESTINATION_UNVERIFIED', 'GitHub returned invalid repository metadata.');
  }
  if (typeof metadata !== 'object' || metadata === null
      || !('id' in metadata) || metadata.id !== PUBLISHER_REPOSITORY_ID
      || !('full_name' in metadata) || metadata.full_name !== PUBLISHER_REPOSITORY) {
    return failure('DESTINATION_MISMATCH', 'GitHub repository identity does not match the approved publisher destination.');
  }
  return { ok: true };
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
  if (!values.agent || !isReportAgent(values.agent)) {
    emit(failure('AGENT_NOT_ALLOWED', 'Agent must be one of claude, codex, grok, copilot.'));
    return;
  }
  if (!values['task-id'] || !values.file) {
    emit(failure('REPORT_INVALID', 'Both --task-id and --file are required.'));
    return;
  }

  const destination = await validateProductionDestination(process.cwd());
  if (!destination.ok) {
    emit(destination);
    return;
  }

  let reportUtf8: string;
  try {
    reportUtf8 = decodeReportUtf8(await readFile(values.file));
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
    emit(failure(code === 'UTF8_INVALID' ? 'UTF8_INVALID' : 'REPORT_INVALID', 'Report file could not be read or decoded.'));
    return;
  }

  let fields;
  try {
    fields = parseAgentReport(reportUtf8, values.agent);
  } catch (error) {
    emit(documentFailure(error));
    return;
  }
  if (fields.TASK_ID !== values['task-id']) {
    emit(failure('REPORT_INVALID', 'TASK_ID argument does not match the report.'));
    return;
  }

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    emit(failure('SUPERVISION_REQUIRED', 'Agent report publication requires an interactive operator to review and confirm the report.'));
    return;
  }
  const confirmation = `PUBLISH ${values.agent} ${fields.TASK_ID}`;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  let answer: string;
  try {
    answer = await prompt.question(
      `\nNo independent agent identity is available. Review the selected report. `
      + `Confirm supervised publication to ${PUBLISHER_REPOSITORY} on branch `
      + `jh-agent-report-${values.agent} for TASK_ID ${fields.TASK_ID}.\n`
      + `Type "${confirmation}" to continue: `,
    );
  } finally {
    prompt.close();
  }
  if (!isSupervisedOperatorConfirmation(true, answer, values.agent, fields.TASK_ID)) {
    emit(failure('OPERATOR_CONFIRMATION_REQUIRED', 'Operator confirmation did not match the displayed report identity.'));
    return;
  }

  // Recheck the effective URLs immediately before invoking the object-only publisher.
  const destinationAgain = await validateProductionDestination(process.cwd());
  if (!destinationAgain.ok) {
    emit(destinationAgain);
    return;
  }

  const scratchDir = await mkdtemp(path.join(tmpdir(), 'jh-agent-report-'));
  try {
    const result = await publishAgentReportCore({
      agent: values.agent,
      taskId: values['task-id'],
      reportUtf8,
      remoteUrl: PUBLISHER_CANONICAL_REMOTE,
      scratchDir,
    });
    emit(result);
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

export function isSupervisedOperatorConfirmation(
  interactive: boolean,
  answer: string,
  agent: ReportAgent,
  taskId: string,
): boolean {
  return interactive && answer.trim() === `PUBLISH ${agent} ${taskId}`;
}

function effectiveRemoteUrls(cwd: string, args: string[]): string[] | null {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: isolatedGitEnvironment(),
    maxBuffer: 1024 * 1024,
  });
  if (result.status !== 0) return null;
  const stdout = result.stdout ?? '';
  return stdout.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
}

function isolatedGitEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  const preservedGitEnvironment = new Set(['GIT_ASKPASS', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM']);
  for (const key of Object.keys(env)) {
    const normalized = key.toUpperCase();
    if (normalized.startsWith('GIT_') && !preservedGitEnvironment.has(normalized)) {
      delete env[key];
    }
  }
  env.GIT_TERMINAL_PROMPT = '0';
  return env;
}

function failure(code: string, message: string): PublishFailure {
  return { ok: false, code, message: redactUntrustedText(message) };
}

function documentFailure(error: unknown): PublishFailure {
  if (error instanceof ReportDocumentError) return failure(error.code, error.message);
  return failure('REPORT_INVALID', 'Report could not be validated.');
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
