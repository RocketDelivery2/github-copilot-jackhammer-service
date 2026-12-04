export const AGENT_REPORT_BRANCH_PREFIX = 'jh-agent-report-';

export type DraftOpenEvent = {
  eventName: string;
  refType: string;
  refName: string;
};

/**
 * Mirrors the `open-pr-on-branch` job condition in `.github/workflows/auto-merge.yml`.
 * GitHub Actions compares `github.ref_name` and evaluates `startsWith` without regard
 * to case. The ref is normalized here so this specification matches that runtime gate.
 */
export function shouldOpenDraftPullRequest(event: DraftOpenEvent): boolean {
  const refName = event.refName.toLocaleLowerCase('en-US');
  return event.eventName === 'create'
    && event.refType === 'branch'
    && refName !== 'main'
    && !refName.startsWith(AGENT_REPORT_BRANCH_PREFIX);
}
