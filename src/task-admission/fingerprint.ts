import crypto from 'node:crypto';
import type { AdmissionTask } from './types.js';

const SHA40 = /^[0-9a-f]{40}$/;

export type FingerprintInput = {
  repositoryId: string;
  sourceCommitSha: string;
  task: AdmissionTask;
};

/**
 * Canonical preimage, UTF-8, LF between fields, no trailing newline.
 * `copilot_prompt` is copied exactly and may itself contain LF.
 * Title is trim + lowercase. Target paths are sorted, then JSON-encoded.
 * Acceptance criteria keep their order.
 *
 * summary, test plan, priority, and type are intentionally outside this
 * preimage until a human changes the version. v1 approvals would not survive
 * a silent field addition.
 */
export function canonicalFingerprintPreimage(input: FingerprintInput): string {
  assertBindingField('repositoryId', input.repositoryId);
  if (!SHA40.test(input.sourceCommitSha)) {
    throw new Error('sourceCommitSha must be 40 lowercase hex characters');
  }
  const title = input.task.title.trim().toLowerCase();
  if (title.length === 0 || title.includes('\n') || title.includes('\r')) {
    throw new Error('title must be a single non-empty line after trim');
  }
  const files = [...input.task.target_files].sort();
  const criteria = [...input.task.acceptance_criteria];
  return [
    'v1',
    `repositoryId=${input.repositoryId}`,
    `sourceCommitSha=${input.sourceCommitSha}`,
    `title=${title}`,
    `target_files=${JSON.stringify(files)}`,
    `acceptance_criteria=${JSON.stringify(criteria)}`,
    `copilot_prompt=${input.task.copilot_prompt}`,
  ].join('\n');
}

export function taskFingerprint(input: FingerprintInput): string {
  return crypto.createHash('sha256').update(canonicalFingerprintPreimage(input), 'utf8').digest('hex');
}

function assertBindingField(name: string, value: string): void {
  if (value.length === 0 || /[\s]/.test(value)) {
    throw new Error(`${name} must be a single non-empty token`);
  }
}
