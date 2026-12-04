import { compareCoordinationProposals } from './coordination.js';
import { taskFingerprint } from './fingerprint.js';
import { renderAdmissionBody } from './markers.js';
import { assessPublisherIssues, readPublisherHistory, type ExpectedPublication } from './reconcile.js';
import type {
  AdmitInput,
  AdmitPorts,
  AdmitResult,
  AdmissionTask,
  ManualDecision,
  Reservation,
  ReservationPort,
} from './types.js';

export { compareCoordinationProposals } from './coordination.js';
export { canonicalFingerprintPreimage, taskFingerprint } from './fingerprint.js';
export { renderAdmissionBody, parseAdmissionMarkers } from './markers.js';
export { RECONCILE_PER_PAGE, assessPublisherIssues, readPublisherHistory } from './reconcile.js';
export { ADMISSION_IMPLEMENTATION_STATUS } from './types.js';

const DEFINITE_CREATE_STATUSES = new Set([400, 401, 403, 404, 422]);

/**
 * Offline admission decision. `mock_publish` talks only to injected ports.
 * There is no Octokit adapter and no runtime registration.
 */
export function admitOffline(input: AdmitInput, ports: AdmitPorts): AdmitResult {
  const validated = validate(input);
  if (validated.code !== 'READY') return validated;
  const { task, fingerprint } = validated;

  const missingLabels = ports.labels.missing(input.requiredLabels);
  if (missingLabels.length > 0) {
    return { code: 'LABEL_UNVERIFIED', detail: missingLabels.join(',') };
  }

  const lockKey = `admission:${input.repositoryId}`;
  if (!ports.lock.tryAcquire(lockKey, input.hostId).acquired) {
    return { code: 'LOCK_UNAVAILABLE' };
  }

  try {
    const scanned = readPublisherHistory(ports.history, input.publisherLogin, input.maxReconcilePages);
    if (scanned.incomplete) return { code: 'RECONCILE_INCOMPLETE' };
    const expected = {
      repositoryId: input.repositoryId,
      sourceCommitSha: input.snapshotCommitSha,
      taskFingerprint: fingerprint,
      nonce: input.approval.nonce,
    };
    const assessment = assessPublisherIssues(scanned.issues, input.publisherLogin, expected);
    if (assessment.kind === 'ambiguous') return { code: 'RECONCILE_AMBIGUOUS' };
    if (assessment.kind === 'binding_conflict') {
      return { code: 'BINDING_CONFLICT', detail: 'history_marker_conflict', issueNumber: assessment.issueNumber };
    }
    if (assessment.kind === 'fork') return { code: 'APPROVAL_FORKED' };

    const existing = ports.reservations.get(input.approval.nonce);
    if (existing) return heldReservation(existing, fingerprint, input.repositoryId);

    if (assessment.kind === 'match') {
      return { code: 'ALREADY_PUBLISHED', issueNumber: assessment.issueNumber, detail: 'history' };
    }

    if (input.mode === 'dry_run') return { code: 'DRY_RUN' };

    const reserved: Reservation = {
      nonce: input.approval.nonce,
      taskFingerprint: fingerprint,
      repositoryId: input.repositoryId,
      sourceCommitSha: input.snapshotCommitSha,
      hostId: input.hostId,
      state: 'reserved',
    };
    if (!ports.reservations.insertIfAbsent(reserved).inserted) {
      return { code: 'APPROVAL_REPLAY', detail: 'reservation_exists' };
    }

    let created;
    try {
      created = ports.create.create({
        title: task.title.trim(),
        body: renderAdmissionBody({
          taskFingerprint: fingerprint,
          nonce: input.approval.nonce,
          repositoryId: input.repositoryId,
          sourceCommitSha: input.snapshotCommitSha,
        }),
      });
    } catch {
      ports.reservations.replace(reserved.nonce, { ...reserved, state: 'ambiguous' });
      return { code: 'AMBIGUOUS_CREATE', detail: 'create_threw' };
    }

    if (created.kind === 'definite_failure' && DEFINITE_CREATE_STATUSES.has(created.status)) {
      ports.reservations.replace(reserved.nonce, { ...reserved, state: 'definite_failure' });
      return { code: 'DEFINITE_CREATE_FAILURE', detail: String(created.status) };
    }
    if (created.kind !== 'created') {
      const detail = created.kind === 'ambiguous' ? created.reason : `status_${created.status}`;
      ports.reservations.replace(reserved.nonce, { ...reserved, state: 'ambiguous' });
      return { code: 'AMBIGUOUS_CREATE', detail };
    }

    return finishCreate(ports, reserved, created.number, input, expected);
  } finally {
    ports.lock.release(lockKey, input.hostId);
  }
}

function finishCreate(
  ports: AdmitPorts,
  reserved: Reservation,
  issueNumber: number,
  input: AdmitInput,
  expected: ExpectedPublication,
): AdmitResult {
  const unresolved: Reservation = { ...reserved, issueNumber, state: 'ambiguous' };
  const after = readPublisherHistory(ports.history, input.publisherLogin, input.maxReconcilePages);
  if (after.incomplete) {
    ports.reservations.replace(reserved.nonce, unresolved);
    return { code: 'MANUAL_RESOLUTION_REQUIRED', detail: 'post_create_history_incomplete', issueNumber };
  }
  const afterAssessment = assessPublisherIssues(after.issues, input.publisherLogin, expected);
  if (afterAssessment.kind === 'ambiguous') {
    ports.reservations.replace(reserved.nonce, unresolved);
    return { code: 'MANUAL_RESOLUTION_REQUIRED', detail: 'post_create_history_ambiguous', issueNumber };
  }
  if (afterAssessment.kind === 'binding_conflict') {
    ports.reservations.replace(reserved.nonce, unresolved);
    return { code: 'BINDING_CONFLICT', detail: 'post_create_history_conflict', issueNumber };
  }
  if (afterAssessment.kind === 'fork') {
    ports.reservations.replace(reserved.nonce, unresolved);
    return { code: 'APPROVAL_FORKED', detail: 'post_create_history_fork', issueNumber };
  }
  ports.reservations.replace(reserved.nonce, { ...reserved, issueNumber, state: 'published' });
  return { code: 'PUBLISHED', issueNumber };
}

/**
 * Records a human decision and does not call a create port.
 * The reservation stays on manual hold so a later admit cannot retry the create.
 */
export function resolveReservationManually(
  reservations: ReservationPort,
  nonce: string,
  decision: ManualDecision,
): AdmitResult {
  const current = reservations.get(nonce);
  if (!current || current.state === 'published') {
    return { code: 'CONFIG_INVALID', detail: 'manual_resolution_target' };
  }
  reservations.replace(nonce, {
    ...current,
    state: 'manual_hold',
    issueNumber: decision.kind === 'found_issue' ? decision.issueNumber : current.issueNumber,
  });
  return {
    code: 'MANUAL_RESOLUTION_REQUIRED',
    detail: decision.kind,
    issueNumber: decision.kind === 'found_issue' ? decision.issueNumber : undefined,
  };
}

type Ready = { code: 'READY'; task: AdmissionTask; fingerprint: string };

function validate(input: AdmitInput): Ready | AdmitResult {
  if (input.mode !== 'dry_run' && input.mode !== 'mock_publish') {
    return { code: 'CONFIG_INVALID', detail: 'mode' };
  }
  if (input.mode === 'mock_publish' && input.allowMockPublish !== true) {
    return { code: 'CONFIG_INVALID', detail: 'mock_publish_disabled' };
  }
  if (!Number.isInteger(input.maxReconcilePages) || input.maxReconcilePages < 1) {
    return { code: 'CONFIG_INVALID', detail: 'maxReconcilePages' };
  }
  if (input.approval.version !== 1 || input.approval.approverType !== 'operator') {
    return { code: 'CONFIG_INVALID', detail: 'approval_shape' };
  }
  const now = Date.parse(input.nowIso);
  const issued = Date.parse(input.approval.issuedAt);
  const expires = Date.parse(input.approval.expiresAt);
  if ([now, issued, expires].some(Number.isNaN) || expires <= issued) {
    return { code: 'CONFIG_INVALID', detail: 'approval_window' };
  }
  if (input.approval.approverUserId !== input.expectedApproverUserId) {
    return { code: 'BINDING_MISMATCH', detail: 'approver' };
  }
  if (input.tasks.length !== 1) {
    return { code: 'BATCH_DENIED', detail: 'one_approval_one_task' };
  }
  const task = input.tasks[0];
  const classification = classifyTask(task);
  if (classification) return { code: 'BATCH_DENIED', detail: classification };

  let fingerprint: string;
  try {
    fingerprint = taskFingerprint({
      repositoryId: input.repositoryId,
      sourceCommitSha: input.snapshotCommitSha,
      task,
    });
  } catch {
    return { code: 'BATCH_DENIED', detail: 'preimage' };
  }
  if (input.approval.repositoryId !== input.repositoryId || input.approval.sourceCommitSha !== input.snapshotCommitSha) {
    return { code: 'BINDING_MISMATCH', detail: 'repository_or_snapshot' };
  }
  if (input.approval.taskFingerprint !== fingerprint) return { code: 'FINGERPRINT_MISMATCH' };
  if (now < issued || now >= expires) return { code: 'APPROVAL_EXPIRED' };
  return { code: 'READY', task, fingerprint };
}

function classifyTask(task: AdmissionTask): string | undefined {
  if (task.target_files.length === 0) return 'empty_target_files';
  if (task.acceptance_criteria.length === 0) return 'empty_acceptance_criteria';
  if (task.copilot_prompt.length === 0) return 'empty_prompt';
  for (const target of task.target_files) {
    if (target.length === 0 || target.startsWith('/') || target.includes('\\') || target.split('/').includes('..')) {
      return 'unsafe_path';
    }
  }
  return undefined;
}

function heldReservation(existing: Reservation, fingerprint: string, repositoryId: string): AdmitResult {
  if (existing.taskFingerprint !== fingerprint || existing.repositoryId !== repositoryId) {
    return { code: 'APPROVAL_REPLAY', detail: 'nonce_bound_elsewhere' };
  }
  if (existing.state === 'published') {
    return { code: 'ALREADY_PUBLISHED', issueNumber: existing.issueNumber, detail: 'reservation' };
  }
  if (existing.state === 'definite_failure') {
    return { code: 'DEFINITE_CREATE_FAILURE', detail: 'no_blind_retry' };
  }
  return { code: 'MANUAL_RESOLUTION_REQUIRED', detail: existing.state, issueNumber: existing.issueNumber };
}
