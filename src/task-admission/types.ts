/**
 * Offline Issue #297 admission types.
 * This module is not wired into the service runtime and has no live publisher.
 */

export const ADMISSION_IMPLEMENTATION_STATUS = 'offline_mock_only' as const;

export type AdmissionTask = {
  title: string;
  target_files: string[];
  acceptance_criteria: string[];
  copilot_prompt: string;
};

export type ApprovalArtifact = {
  version: 1;
  repositoryId: string;
  sourceCommitSha: string;
  taskFingerprint: string;
  nonce: string;
  approverType: 'operator';
  approverUserId: string;
  issuedAt: string;
  expiresAt: string;
};

export type ReservationState =
  | 'reserved'
  | 'published'
  | 'definite_failure'
  | 'ambiguous'
  | 'manual_hold';

export type Reservation = {
  nonce: string;
  taskFingerprint: string;
  repositoryId: string;
  sourceCommitSha: string;
  hostId: string;
  state: ReservationState;
  issueNumber?: number;
};

export type ListedIssue = {
  number: number;
  creatorLogin: string;
  body: string;
  createdAt: string;
};

/** History reads have no `since` field. GitHub `since` filters updated_at, not created_at. */
export type ListPageQuery = {
  creatorLogin: string;
  page: number;
  perPage: number;
};

export type CreateOutcome =
  | { kind: 'created'; number: number; url: string }
  | { kind: 'definite_failure'; status: number }
  | { kind: 'ambiguous'; reason: string };

export interface ReservationPort {
  get(nonce: string): Reservation | undefined;
  insertIfAbsent(record: Reservation): { inserted: boolean; current: Reservation };
  replace(nonce: string, next: Reservation): void;
}

export interface LockPort {
  tryAcquire(key: string, owner: string): { acquired: boolean };
  release(key: string, owner: string): void;
}

export interface IssueHistoryPort {
  listPage(query: ListPageQuery): { issues: ListedIssue[]; hasNext: boolean };
}

export interface IssueCreatePort {
  create(input: { title: string; body: string }): CreateOutcome;
}

export interface LabelReadPort {
  missing(names: readonly string[]): readonly string[];
}

export type AdmitCode =
  | 'DRY_RUN'
  | 'PUBLISHED'
  | 'ALREADY_PUBLISHED'
  | 'BATCH_DENIED'
  | 'BINDING_MISMATCH'
  | 'BINDING_CONFLICT'
  | 'FINGERPRINT_MISMATCH'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_REPLAY'
  | 'LOCK_UNAVAILABLE'
  | 'RECONCILE_INCOMPLETE'
  | 'RECONCILE_AMBIGUOUS'
  | 'APPROVAL_FORKED'
  | 'DEFINITE_CREATE_FAILURE'
  | 'AMBIGUOUS_CREATE'
  | 'MANUAL_RESOLUTION_REQUIRED'
  | 'LABEL_UNVERIFIED'
  | 'CONFIG_INVALID';

export type AdmitResult = {
  code: AdmitCode;
  detail?: string;
  issueNumber?: number;
};

export type ManualDecision =
  | { kind: 'found_issue'; issueNumber: number }
  | { kind: 'confirmed_absent' };

export type AdmitMode = 'dry_run' | 'mock_publish';

export type AdmitInput = {
  mode: AdmitMode;
  /** mock_publish is a test seam. It stays disabled unless a test sets this true. */
  allowMockPublish?: boolean;
  hostId: string;
  publisherLogin: string;
  expectedApproverUserId: string;
  repositoryId: string;
  snapshotCommitSha: string;
  tasks: readonly AdmissionTask[];
  approval: ApprovalArtifact;
  requiredLabels: readonly string[];
  maxReconcilePages: number;
  nowIso: string;
};

export type AdmitPorts = {
  reservations: ReservationPort;
  lock: LockPort;
  history: IssueHistoryPort;
  create: IssueCreatePort;
  labels: LabelReadPort;
};
