import { parseAdmissionMarkers } from './markers.js';
import type { IssueHistoryPort, ListedIssue } from './types.js';

export const RECONCILE_PER_PAGE = 100;

export type HistoryAssessment =
  | { kind: 'incomplete' }
  | { kind: 'ambiguous' }
  | { kind: 'fork' }
  | { kind: 'binding_conflict'; issueNumber: number }
  | { kind: 'match'; issueNumber: number }
  | { kind: 'clear' };

export type ExpectedPublication = {
  repositoryId: string;
  sourceCommitSha: string;
  taskFingerprint: string;
  nonce: string;
};

export function readPublisherHistory(
  history: IssueHistoryPort,
  publisherLogin: string,
  maxPages: number,
): { issues: ListedIssue[]; incomplete: boolean } {
  const issues: ListedIssue[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const result = history.listPage({
      creatorLogin: publisherLogin,
      page,
      perPage: RECONCILE_PER_PAGE,
    });
    issues.push(...result.issues);
    if (!result.hasNext) return { issues, incomplete: false };
  }
  return { issues, incomplete: true };
}

/**
 * Publisher-authored issues only. Other creators are ignored so a planted body
 * cannot suppress a publisher scan. Ambiguous publisher markers fail closed.
 * A full match requires repository, snapshot, fingerprint, and nonce together.
 * Fingerprint and nonce are the task identity. When both differ, the issue is
 * unrelated even if the repository id or snapshot SHA matches, so a later task
 * in the same repository can still be admitted. When either identity matches,
 * every other field must match or the result is a binding conflict. Two full
 * matches are a fork.
 */
export function assessPublisherIssues(
  issues: readonly ListedIssue[],
  publisherLogin: string,
  expected: ExpectedPublication,
): HistoryAssessment {
  const fullMatches: number[] = [];
  for (const issue of issues) {
    if (issue.creatorLogin !== publisherLogin) continue;
    const parsed = parseAdmissionMarkers(issue.body);
    if (parsed.kind === 'absent') continue;
    if (parsed.kind === 'ambiguous') return { kind: 'ambiguous' };
    const relation = publicationRelation(parsed.markers, expected);
    if (relation === 'conflict') return { kind: 'binding_conflict', issueNumber: issue.number };
    if (relation === 'full') fullMatches.push(issue.number);
  }
  if (fullMatches.length > 1) return { kind: 'fork' };
  if (fullMatches.length === 1) return { kind: 'match', issueNumber: fullMatches[0] };
  return { kind: 'clear' };
}

function publicationRelation(
  markers: ExpectedPublication,
  expected: ExpectedPublication,
): 'unrelated' | 'full' | 'conflict' {
  const fingerprintMatches = markers.taskFingerprint === expected.taskFingerprint;
  const nonceMatches = markers.nonce === expected.nonce;
  if (!fingerprintMatches && !nonceMatches) return 'unrelated';
  const repositoryMatches = markers.repositoryId === expected.repositoryId;
  const snapshotMatches = markers.sourceCommitSha === expected.sourceCommitSha;
  if (fingerprintMatches && nonceMatches && repositoryMatches && snapshotMatches) return 'full';
  return 'conflict';
}
