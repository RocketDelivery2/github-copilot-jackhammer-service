export const AGENT_REPORT_BRANCH_PREFIX = 'jh-agent-report-';

export type DraftOpenEvent = {
  eventName: string;
  refType: string;
  refName: string;
};

/**
 * Mirrors the `open-pr-on-branch` job condition in `.github/workflows/auto-merge.yml`.
 * The workflow expression is the runtime gate. This function is the tested specification.
 */
export function shouldOpenDraftPullRequest(event: DraftOpenEvent): boolean {
  return event.eventName === 'create'
    && event.refType === 'branch'
    && event.refName !== 'main'
    && !event.refName.startsWith(AGENT_REPORT_BRANCH_PREFIX);
}
