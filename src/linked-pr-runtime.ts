import { detectCopilotQuestion, extractCopilotGuidance } from './brain.js';
import type {
  allChecksPassed,
  anyCheckFailed,
  approvePR,
  closeIssue,
  deleteBranch,
  getPR,
  getPRChecks,
  getPRComments,
  getPRReviews,
  mergePR,
  postComment,
} from './github.js';
import type { createContinuationComment } from './openai.js';
import type { AppConfig } from './config.js';
import type { PullRequestAutomationPolicy } from './runtime-policy.js';
import type { ActiveWorkItem, CopilotResult, QueueState } from './types.js';

export type LinkedPRRuntimeDependencies = {
  config: Pick<AppConfig, 'DRY_RUN' | 'COPILOT_ASSIGNEE'>;
  automation: PullRequestAutomationPolicy;
  getPR: typeof getPR;
  getPRComments: typeof getPRComments;
  getPRReviews: typeof getPRReviews;
  getPRChecks: typeof getPRChecks;
  allChecksPassed: typeof allChecksPassed;
  anyCheckFailed: typeof anyCheckFailed;
  createContinuationComment: typeof createContinuationComment;
  postComment: typeof postComment;
  approvePR: typeof approvePR;
  mergePR: typeof mergePR;
  completeActiveWork: (
    state: QueueState,
    active: ActiveWorkItem,
    prNumber: number,
    headRef: string,
  ) => Promise<void>;
  recordResult: (
    state: QueueState,
    active: ActiveWorkItem,
    outcome: CopilotResult['outcome'],
    summary: string,
  ) => void;
};

export type ActiveWorkCompletionDependencies = {
  config: Pick<AppConfig, 'DRY_RUN'>;
  automation: Pick<PullRequestAutomationPolicy, 'closeIssueAfterMerge' | 'deleteBranchAfterMerge'>;
  closeIssue: typeof closeIssue;
  deleteBranch: typeof deleteBranch;
  recordResult: LinkedPRRuntimeDependencies['recordResult'];
};

export async function completeActiveWork(
  state: QueueState,
  active: ActiveWorkItem,
  prNumber: number,
  headRef: string,
  dependencies: ActiveWorkCompletionDependencies,
): Promise<void> {
  dependencies.recordResult(state, active, 'merged', `PR #${prNumber} merged successfully.`);

  if (!dependencies.config.DRY_RUN && dependencies.automation.closeIssueAfterMerge) {
    await dependencies.closeIssue(active.issueNumber);
  }
  if (!dependencies.config.DRY_RUN && dependencies.automation.deleteBranchAfterMerge) {
    await dependencies.deleteBranch(headRef);
  }
  state.activeWorkItem = undefined;
  console.log(`Active work #${active.issueNumber} completed.`);
}

export async function handleLinkedPR(
  state: QueueState,
  active: ActiveWorkItem,
  dependencies: LinkedPRRuntimeDependencies,
): Promise<boolean> {
  const prNumber = active.linkedPRNumber!;
  let pr;
  try {
    pr = await dependencies.getPR(prNumber);
  } catch {
    console.log(`PR #${prNumber} not found; clearing linked PR reference.`);
    active.linkedPRNumber = undefined;
    active.linkedPRUrl = undefined;
    return true;
  }

  if (pr.merged) {
    console.log(`PR #${prNumber} already merged; completing active work.`);
    await dependencies.completeActiveWork(state, active, prNumber, pr.headRef);
    return false;
  }

  if (pr.state === 'closed') {
    console.log(`PR #${prNumber} closed without merge; clearing active work.`);
    dependencies.recordResult(state, active, 'error', 'PR was closed without merging.');
    state.activeWorkItem = undefined;
    return false;
  }

  const [prComments, reviews, checks] = await Promise.all([
    dependencies.getPRComments(prNumber),
    dependencies.getPRReviews(prNumber),
    dependencies.getPRChecks(prNumber),
  ]);

  const prText = [pr.body, ...prComments, ...reviews.map(review => review.body)].join('\n\n');
  const prGuidance = extractCopilotGuidance(prText);
  const hasCopilotQuestion = prGuidance.hasCopilotQuestion || detectCopilotQuestion(prText);
  const checksFailed = dependencies.anyCheckFailed(checks);
  const checksOk = dependencies.allChecksPassed(checks);

  if (hasCopilotQuestion || prGuidance.blockers.length > 0) {
    console.log(`Copilot question or blockers detected on PR #${prNumber}; posting continuation.`);
    const prContext = `PR #${prNumber}: ${pr.title}\n${pr.body.slice(0, 2000)}`;
    if (!dependencies.config.DRY_RUN) {
      const comment = await dependencies.createContinuationComment(
        active,
        state.extractedCopilotGuidance ?? null,
        state.recentCopilotResults,
        prContext,
      );
      await dependencies.postComment(prNumber, comment);
    } else {
      console.log('[DRY RUN] Would post PR continuation comment.');
    }
    dependencies.recordResult(state, active, 'question', 'Copilot question detected on PR; continuation posted.');
    return true;
  }

  if (checksFailed) {
    console.log(`Checks failed on PR #${prNumber}; notifying Copilot.`);
    const failedNames = checks
      .filter(check => check.conclusion === 'failure' || check.conclusion === 'error')
      .map(check => check.name);
    if (!dependencies.config.DRY_RUN) {
      await dependencies.postComment(
        prNumber,
        `@${dependencies.config.COPILOT_ASSIGNEE || 'copilot'} The following checks have failed: ${failedNames.join(', ')}. Please fix them and push an update.`,
      );
    } else {
      console.log('[DRY RUN] Would post check failure comment.');
    }
    dependencies.recordResult(state, active, 'error', `Checks failed: ${failedNames.join(', ')}`);
    return true;
  }

  if (!checksOk) {
    console.log(`PR #${prNumber} checks still pending; waiting...`);
    return true;
  }

  const alreadyApproved = reviews.some(review => review.state === 'APPROVED');
  if (!dependencies.config.DRY_RUN && dependencies.automation.autoApprove && !alreadyApproved) {
    await dependencies.approvePR(prNumber);
  }

  if (!dependencies.config.DRY_RUN && dependencies.automation.autoMerge && pr.mergeable !== false) {
    // A thrown merge error propagates: no success is recorded and active work is kept.
    const mergeResult: unknown = await dependencies.mergePR(prNumber, dependencies.automation.mergeMethod);
    if (!isConfirmedMerge(mergeResult)) {
      // Fail closed: no merged result, no issue close, no branch delete. The
      // GitHub response message is untrusted and is deliberately not recorded.
      console.log(`PR #${prNumber}: merge not confirmed; keeping active work.`);
      dependencies.recordResult(
        state,
        active,
        'error',
        `Merge of PR #${prNumber} was not confirmed (merged !== true); active work kept.`,
      );
      return true;
    }
    await dependencies.completeActiveWork(state, active, prNumber, pr.headRef);
    return false;
  }

  console.log(`PR #${prNumber}: checks pass, awaiting manual merge (FULL_AUTOPILOT/AUTO_MERGE_PR not enabled).`);
  return true;
}

/**
 * True only for a merge result object whose `merged` field is exactly `true`.
 * Missing, non-object, or non-boolean results are treated as not merged.
 */
export function isConfirmedMerge(result: unknown): boolean {
  return typeof result === 'object'
    && result !== null
    && (result as { merged?: unknown }).merged === true;
}
