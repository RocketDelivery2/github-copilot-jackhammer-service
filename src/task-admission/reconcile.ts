import { parseAdmissionMarkers } from './markers.js';
import type { IssueHistoryPort, ListedIssue } from './types.js';

export const RECONCILE_PER_PAGE = 100;

export type HistoryAssessment =
  | { kind: 'incomplete' }
  | { kind: 'ambiguous' }
  | { kind: 'fork' }
  | { kind: 'match'; issueNumber: number }
  | { kind: 'clear' };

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
 * cannot suppress or fork a publisher scan. Ambiguous publisher markers fail closed.
 * Two publisher issues for the same fingerprint, or the same nonce, are a fork.
 */
export function assessPublisherIssues(
  issues: readonly ListedIssue[],
  publisherLogin: string,
  expected: { repositoryId: string; taskFingerprint: string; nonce: string },
): HistoryAssessment {
  const matches: Array<{ issueNumber: number; nonce: string; taskFingerprint: string }> = [];
  for (const issue of issues) {
    if (issue.creatorLogin !== publisherLogin) continue;
    const parsed = parseAdmissionMarkers(issue.body);
    if (parsed.kind === 'absent') continue;
    if (parsed.kind === 'ambiguous') return { kind: 'ambiguous' };
    if (parsed.markers.repositoryId !== expected.repositoryId) continue;
    const sameFingerprint = parsed.markers.taskFingerprint === expected.taskFingerprint;
    const sameNonce = parsed.markers.nonce === expected.nonce;
    if (!sameFingerprint && !sameNonce) continue;
    matches.push({
      issueNumber: issue.number,
      nonce: parsed.markers.nonce,
      taskFingerprint: parsed.markers.taskFingerprint,
    });
  }
  if (matches.length === 0) return { kind: 'clear' };
  const nonces = new Set(matches.map(match => match.nonce));
  const fingerprints = new Set(matches.map(match => match.taskFingerprint));
  if (matches.length > 1 || nonces.size > 1 || fingerprints.size > 1) return { kind: 'fork' };
  return { kind: 'match', issueNumber: matches[0].issueNumber };
}
