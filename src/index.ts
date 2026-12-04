import path from 'node:path';
import process from 'node:process';
import { readFile } from 'node:fs/promises';
import yargs from 'yargs/yargs';
import { hideBin } from 'yargs/helpers';
import { config } from './config.js';
import { ensureRepo, snapshotRepo, zipRepo } from './repo.js';
import { createTasks, createContinuationComment } from './openai.js';
import {
  createIssue, doctorGithub, ensureLabels, findExistingIssueByHash,
  getIssue, getIssueComments, findLinkedPRs,
  getPR, getPRComments, getPRReviews, getPRChecks,
  allChecksPassed, anyCheckFailed,
  postComment, approvePR, mergePR, closeIssue, deleteBranch,
} from './github.js';
import { taskHash } from './hash.js';
import { buildPullRequestAutomationPolicy } from './runtime-policy.js';
import { handleLinkedPR, type LinkedPRRuntimeDependencies } from './linked-pr-runtime.js';
import { loadState, saveState } from './state.js';
import { extractCopilotGuidance, rebalanceQueue } from './brain.js';
import type { ActiveWorkItem, CommandQueueItem, CopilotResult, QueueState } from './types.js';
import { applyIndustryStandardsPriority } from './standards.js';
import {
  buildAdaptivePreviewSkillApprovalCheckpoints,
  buildAdaptivePreviewSkillExecutionPlans,
  buildAdaptivePreviewCommandCaptureRequests,
  captureAdaptivePreviewCommandRunnerFeedback,
  captureAdaptivePreviewJournal,
  createAdaptiveQueuePreview,
  loadAdaptivePreviewApprovalStatePersistence,
  loadAdaptivePreviewDecisionInputs,
  selectAdaptivePreviewSkills,
} from './orchestration/adapter.js';
import type { AdaptivePreviewSkillTask, AdaptivePreviewValidationProbe } from './orchestration/adapter.js';
import { createSkillMetadataIndex } from './skills/registry.js';

const argv = yargs(hideBin(process.argv))
  .option('once', { type: 'boolean', default: false })
  .option('doctor', { type: 'boolean', default: false })
  .parseSync();

const workRoot = path.resolve(process.cwd(), '.work');
const repoDir = path.join(workRoot, `${config.GITHUB_OWNER}-${config.GITHUB_REPO}`);
const statePath = path.resolve(process.cwd(), config.STATE_FILE);
const zipPath = path.resolve(process.cwd(), '.ai', 'jackhammer-repo-main.zip');
const prAutomation = buildPullRequestAutomationPolicy(config);
const linkedPRRuntime: LinkedPRRuntimeDependencies = {
  config: { DRY_RUN: config.DRY_RUN, COPILOT_ASSIGNEE: config.COPILOT_ASSIGNEE },
  automation: prAutomation,
  getPR,
  getPRComments,
  getPRReviews,
  getPRChecks,
  allChecksPassed,
  anyCheckFailed,
  createContinuationComment,
  postComment,
  approvePR,
  mergePR,
  completeActiveWork,
  recordResult,
};

function sleep(ms: number) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function doctor() {
  console.log('GitHub Copilot JackHammer Service: checking configuration...');
  console.log(`Repo: ${config.GITHUB_OWNER}/${config.GITHUB_REPO}`);
  console.log(`Branch: ${config.BASE_BRANCH}`);
  console.log(`Dry run: ${config.DRY_RUN}`);
  console.log(`Full autopilot: ${config.FULL_AUTOPILOT}`);
  await doctorGithub();
  console.log('OpenAI key present:', Boolean(config.OPENAI_API_KEY));
  console.log('GitHub Copilot JackHammer Service doctor complete.');
}

// Active-work handling

/**
 * Handles the current active work item (issue + optional linked PR).
 * Returns true if active work is still in progress; false if it completed/cleared.
 */
async function handleActiveWork(state: QueueState): Promise<boolean> {
  const active = state.activeWorkItem;
  if (!active) return false;

  console.log(`Active work: #${active.issueNumber} "${active.title}"`);

  // Refresh issue state.
  let issue;
  try {
    issue = await getIssue(active.issueNumber);
  } catch {
    console.log(`Issue #${active.issueNumber} not found; clearing active work.`);
    state.activeWorkItem = undefined;
    return false;
  }

  if (issue.state === 'closed') {
    console.log(`Issue #${active.issueNumber} is closed; recording result and clearing active work.`);
    recordResult(state, active, 'merged', 'Issue was closed.');
    state.activeWorkItem = undefined;
    return false;
  }

  // Gather all text from the issue for guidance extraction.
  const issueComments = await getIssueComments(active.issueNumber);
  const allIssueText = [issue.body, ...issueComments].join('\n\n');
  state.extractedCopilotGuidance = extractCopilotGuidance(allIssueText);

  // Find linked PRs if we don't have one yet.
  if (!active.linkedPRNumber) {
    const prs = await findLinkedPRs(active.issueNumber);
    const openPR = prs.find(p => p.state === 'open' && !p.merged);
    if (openPR) {
      active.linkedPRNumber = openPR.number;
      active.linkedPRUrl = openPR.url;
      console.log(`Found linked PR #${openPR.number}: ${openPR.url}`);
    }
  }

  // If we have a linked PR, handle the PR lifecycle.
  if (active.linkedPRNumber) {
    const handled = await handleLinkedPR(state, active, linkedPRRuntime);
    return handled;
  }

  // No linked PR yet: check if Copilot is asking a question or needs continuation.
  if (state.extractedCopilotGuidance.hasCopilotQuestion) {
    console.log(`Copilot question detected on issue #${active.issueNumber}; posting continuation comment.`);
    if (!config.DRY_RUN) {
      const comment = await createContinuationComment(active, state.extractedCopilotGuidance, state.recentCopilotResults, '');
      await postComment(active.issueNumber, comment);
    } else {
      console.log('[DRY RUN] Would post continuation comment.');
    }
  } else {
    console.log(`Issue #${active.issueNumber} is open and assigned; waiting for Copilot to create a PR.`);
  }

  return true; // still in progress
}

async function completeActiveWork(state: QueueState, active: ActiveWorkItem, prNumber: number, headRef: string): Promise<void> {
  recordResult(state, active, 'merged', `PR #${prNumber} merged successfully.`);

  if (!config.DRY_RUN && prAutomation.closeIssueAfterMerge) {
    await closeIssue(active.issueNumber);
  }
  if (!config.DRY_RUN && prAutomation.deleteBranchAfterMerge) {
    await deleteBranch(headRef);
  }
  state.activeWorkItem = undefined;
  console.log(`Active work #${active.issueNumber} completed.`);
}

function recordResult(state: QueueState, active: ActiveWorkItem, outcome: CopilotResult['outcome'], summary: string): void {
  state.recentCopilotResults = [
    { issueNumber: active.issueNumber, title: active.title, outcome, summary, recordedAt: new Date().toISOString() },
    ...state.recentCopilotResults,
  ].slice(0, 20); // keep last 20 results
}

function parseAdaptivePreviewValidationProbes(raw: string): AdaptivePreviewValidationProbe[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('ADAPTIVE_PREVIEW_VALIDATION_PROBES must be a valid JSON array.');
  }

  if (!Array.isArray(parsed)) {
    throw new Error('ADAPTIVE_PREVIEW_VALIDATION_PROBES must be a JSON array.');
  }

  return parsed.map((entry, index) => parseValidationProbe(entry, index));
}

function parseValidationProbe(value: unknown, index: number): AdaptivePreviewValidationProbe {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`ADAPTIVE_PREVIEW_VALIDATION_PROBES[${index}] must be an object.`);
  }

  const probe = value as Record<string, unknown>;
  if (typeof probe.command !== 'string' || probe.command.trim().length === 0) {
    throw new Error(`ADAPTIVE_PREVIEW_VALIDATION_PROBES[${index}].command must be a non-empty string.`);
  }

  if (probe.args !== undefined && (!Array.isArray(probe.args) || probe.args.some(arg => typeof arg !== 'string'))) {
    throw new Error(`ADAPTIVE_PREVIEW_VALIDATION_PROBES[${index}].args must be an array of strings.`);
  }

  if (probe.cwd !== undefined && typeof probe.cwd !== 'string') {
    throw new Error(`ADAPTIVE_PREVIEW_VALIDATION_PROBES[${index}].cwd must be a string.`);
  }

  if (probe.timeoutMs !== undefined && (!Number.isFinite(probe.timeoutMs) || Number(probe.timeoutMs) <= 0)) {
    throw new Error(`ADAPTIVE_PREVIEW_VALIDATION_PROBES[${index}].timeoutMs must be a positive number.`);
  }

  if (probe.workItemId !== undefined && typeof probe.workItemId !== 'string') {
    throw new Error(`ADAPTIVE_PREVIEW_VALIDATION_PROBES[${index}].workItemId must be a string.`);
  }

  return {
    command: probe.command.trim(),
    args: Array.isArray(probe.args) ? probe.args : undefined,
    cwd: typeof probe.cwd === 'string' ? probe.cwd : undefined,
    timeoutMs: probe.timeoutMs === undefined ? undefined : Number(probe.timeoutMs),
    workItemId: typeof probe.workItemId === 'string' ? probe.workItemId : undefined,
  };
}

async function loadAdaptivePreviewSkillMetadataIndex() {
  const skillRelativePaths = [
    'skills/repo-inspection/skill.md',
    'skills/typescript-patch/skill.md',
    'skills/validation/skill.md',
    'skills/error-recovery/skill.md',
  ] as const;

  const sources = await Promise.all(skillRelativePaths.map(async relativePath => {
    const absolutePath = path.resolve(process.cwd(), relativePath);
    const markdown = await readFile(absolutePath, 'utf8');
    return {
      skillPath: relativePath,
      markdown,
    };
  }));

  return createSkillMetadataIndex(sources);
}

function buildAdaptivePreviewSkillTasks(
  state: QueueState,
  queueSignals: readonly { kind: string; message: string; workItemId?: string }[],
): AdaptivePreviewSkillTask[] {
  const tasks: AdaptivePreviewSkillTask[] = [];

  if (state.activeWorkItem) {
    tasks.push({
      id: `active:${state.activeWorkItem.issueNumber}`,
      title: state.activeWorkItem.title,
      description: state.activeWorkItem.issueUrl,
    });
  }

  for (const queueItem of state.commandQueue.slice(0, 3)) {
    const id = queueItem.issueNumber ? `issue:${queueItem.issueNumber}` : `queue:${queueItem.hash}`;
    tasks.push({
      id,
      title: queueItem.title,
      description: queueItem.prompt,
    });
  }

  for (const signal of queueSignals.slice(0, 4)) {
    tasks.push({
      id: signal.workItemId ? `signal:${signal.workItemId}:${signal.kind}` : `signal:${signal.kind}`,
      title: signal.kind,
      description: signal.message,
    });
  }

  return dedupeSkillTasks(tasks);
}

function dedupeSkillTasks(tasks: readonly AdaptivePreviewSkillTask[]): AdaptivePreviewSkillTask[] {
  const seen = new Set<string>();
  const deduped: AdaptivePreviewSkillTask[] = [];
  for (const task of tasks) {
    if (seen.has(task.id)) {
      continue;
    }
    seen.add(task.id);
    deduped.push(task);
  }
  return deduped;
}

// Main run loop

async function runOnce(): Promise<void> {
  // 1. Sync repo and build snapshot.
  const git = await ensureRepo(repoDir);
  const snapshot = await snapshotRepo(repoDir, git);
  await zipRepo(repoDir, zipPath);
  snapshot.zipPath = zipPath;

  const state = await loadState(statePath);
  if (state.lastCommitSha === snapshot.commitSha) {
    console.log(`No new commit since ${snapshot.commitSha}; checking active work and queue.`);
  }

  if (config.ADAPTIVE_QUEUE_ENABLED) {
    const skillMetadataIndex = await loadAdaptivePreviewSkillMetadataIndex();
    const previewRequests = buildAdaptivePreviewCommandCaptureRequests({
      enabled: true,
      source: config.ADAPTIVE_PREVIEW_CAPTURE_SOURCE,
      limit: config.ADAPTIVE_PREVIEW_CAPTURE_LIMIT,
      recentResults: state.recentCopilotResults,
      validationProbes: config.ADAPTIVE_PREVIEW_CAPTURE_SOURCE === 'validation-probes'
        ? parseAdaptivePreviewValidationProbes(config.ADAPTIVE_PREVIEW_VALIDATION_PROBES)
        : [],
      defaultCwd: process.cwd(),
      nodeExecutable: process.execPath,
    });
    const previewCapture = await captureAdaptivePreviewCommandRunnerFeedback({
      enabled: true,
      requests: previewRequests,
      captureLimit: config.ADAPTIVE_PREVIEW_CAPTURE_LIMIT,
    });
    const previewSkillTasks = buildAdaptivePreviewSkillTasks(state, previewCapture.queueSignals);
    const skillSelections = selectAdaptivePreviewSkills({
      enabled: true,
      skillIndex: skillMetadataIndex,
      tasks: previewSkillTasks,
      maxSelections: 8,
      maxMatchesPerTask: 1,
    });
    const skillExecutionPlans = await buildAdaptivePreviewSkillExecutionPlans({
      enabled: true,
      skillSelections,
      skillIndex: skillMetadataIndex,
      maxPlans: 8,
      maxStepsPerPlan: 6,
    });
    const skillApprovalCheckpoints = buildAdaptivePreviewSkillApprovalCheckpoints({
      enabled: true,
      skillExecutionPlans,
      maxCheckpoints: 16,
    });
    const previewDecisionInputs = await loadAdaptivePreviewDecisionInputs({
      enabled: true,
      filePath: config.ADAPTIVE_PREVIEW_DECISION_INPUTS_FILE || undefined,
    });
    const previewApprovalStatePersistence = await loadAdaptivePreviewApprovalStatePersistence({
      enabled: true,
      filePath: config.ADAPTIVE_PREVIEW_APPROVAL_STATE_FILE || undefined,
    });
    const adaptivePreview = createAdaptiveQueuePreview({
      activeWorkItem: state.activeWorkItem,
      commandQueue: state.commandQueue,
      guidance: state.extractedCopilotGuidance ?? null,
      recentResults: state.recentCopilotResults,
      executionEvents: previewCapture.executionEvents,
      queueSignals: previewCapture.queueSignals,
      skillSelections,
      skillExecutionPlans,
      skillApprovalCheckpoints,
      skillApprovalDecisionInputs: previewDecisionInputs,
      approvalStatePersistence: previewApprovalStatePersistence,
    }, { enabled: true });
    const skillApprovalDecisions = adaptivePreview.skillApprovalDecisions;
    const journalRecords = await captureAdaptivePreviewJournal(adaptivePreview, {
      enabled: true,
      journalPath: path.resolve(process.cwd(), config.ADAPTIVE_EVENT_JOURNAL_PATH),
      retentionLimit: config.ADAPTIVE_EVENT_JOURNAL_RETENTION,
    });
    if (previewCapture.commandResults.length > 0) {
      console.log(`Adaptive queue preview captured ${previewCapture.commandResults.length} command result(s).`);
    }
    if (journalRecords.length > 0) {
      console.log(`Adaptive queue preview appended ${journalRecords.length} journal record(s).`);
    }
    if (skillSelections.length > 0) {
      console.log(`Adaptive queue preview selected ${skillSelections.length} skill metadata record(s).`);
    }
    if (skillExecutionPlans.length > 0) {
      console.log(`Adaptive queue preview generated ${skillExecutionPlans.length} dry-run skill execution plan(s).`);
    }
    if (skillApprovalCheckpoints.length > 0) {
      console.log(`Adaptive queue preview generated ${skillApprovalCheckpoints.length} approval checkpoint(s).`);
    }
    if (skillApprovalDecisions.length > 0) {
      console.log(`Adaptive queue preview applied ${skillApprovalDecisions.length} approval decision(s).`);
    }
    if (previewDecisionInputs.length > 0) {
      console.log(`Adaptive queue preview loaded ${previewDecisionInputs.length} decision input(s) from ${config.ADAPTIVE_PREVIEW_DECISION_INPUTS_FILE}.`);
    }
    if (previewApprovalStatePersistence && previewApprovalStatePersistence.checkpoints.length > 0) {
      console.log(`Adaptive queue preview loaded ${previewApprovalStatePersistence.checkpoints.length} approval state checkpoint(s) from ${config.ADAPTIVE_PREVIEW_APPROVAL_STATE_FILE}.`);
    }
    console.log(`Adaptive queue preview planned ${adaptivePreview.scheduledWorkItemIds.length} item(s); existing scheduling flow remains active.`);
  }

  // 2. Active-work-first: handle active work before doing anything else.
  if (state.activeWorkItem) {
    const stillInProgress = await handleActiveWork(state);
    await saveState(statePath, state);
    if (stillInProgress) {
      console.log('Active work still in progress; skipping queue generation this cycle.');
      return;
    }
  }

  // 3. Rebalance existing command queue using latest signals.
  if (state.commandQueue.length > 0) {
    state.commandQueue = rebalanceQueue(state.commandQueue, {
      guidance: state.extractedCopilotGuidance ?? null,
      failedChecks: false,
      hasTests: false,
      hasBuildIssue: false,
      hasLintIssue: false,
      isProductionReady: false,
    });

    // Start the next queue item as the active work.
    const next = state.commandQueue.shift()!;
    if (next.issueNumber) {
      state.activeWorkItem = {
        issueNumber: next.issueNumber,
        issueUrl: next.issueUrl ?? '',
        title: next.title,
        startedAt: new Date().toISOString(),
      };
      console.log(`Starting next queue item: #${next.issueNumber} "${next.title}"`);
      await saveState(statePath, state);
      return;
    }
  }

  // 4. No queue items and no active work: generate new tasks from repo snapshot.
  console.log(`Snapshot ${snapshot.commitSha}: ${snapshot.fileCount} files; asking OpenAI for tasks...`);
  const tasks = await createTasks(
    snapshot,
    zipPath,
    state.extractedCopilotGuidance ?? null,
    state.recentCopilotResults,
  );
  const prioritizedTasks = applyIndustryStandardsPriority(tasks, snapshot);
  console.log(`OpenAI proposed ${tasks.length} task(s); Industry Standards Brain prioritized queue order.`);

  await ensureLabels();
  let firstNewIssue: ActiveWorkItem | null = null;

  for (const task of prioritizedTasks) {
    const hash = taskHash(task);
    if (state.createdIssueHashes[hash]) {
      console.log(`Skip duplicate from state: ${task.title}`);
      continue;
    }
    const existing = await findExistingIssueByHash(hash);
    if (existing) {
      console.log(`Skip duplicate on GitHub: ${task.title} -> ${existing.url}`);
      state.createdIssueHashes[hash] = { issueNumber: existing.number, url: existing.url, title: task.title, createdAt: new Date().toISOString() };
      continue;
    }
    if (config.DRY_RUN) {
      console.log(`[DRY RUN] Would create issue: ${task.title}`);
      continue;
    }
    const issue = await createIssue(task, hash, snapshot.commitSha);
    console.log(`Created #${issue.number}: ${issue.url}`);
    state.createdIssueHashes[hash] = { issueNumber: issue.number, url: issue.url, title: task.title, createdAt: new Date().toISOString() };

    const queueItem: CommandQueueItem = {
      hash,
      title: task.title,
      priority: task.priority,
      issueNumber: issue.number,
      issueUrl: issue.url,
      prompt: task.copilot_prompt,
    };

    if (!firstNewIssue) {
      // The first new issue becomes the active work item immediately.
      firstNewIssue = {
        issueNumber: issue.number,
        issueUrl: issue.url,
        title: task.title,
        startedAt: new Date().toISOString(),
      };
    } else {
      state.commandQueue.push(queueItem);
    }
  }

  if (firstNewIssue) {
    state.activeWorkItem = firstNewIssue;
    console.log(`Active work set to #${firstNewIssue.issueNumber} "${firstNewIssue.title}"`);
  }

  state.lastCommitSha = snapshot.commitSha;
  await saveState(statePath, state);
  console.log(`GitHub Copilot JackHammer Service run complete.`);
}

async function main() {
  if (argv.doctor) return doctor();

  const startTime = Date.now();
  const maxMs = config.MAX_RUNTIME_HOURS * 60 * 60 * 1000;

  do {
    if (Date.now() - startTime > maxMs) {
      console.log(`MAX_RUNTIME_HOURS (${config.MAX_RUNTIME_HOURS}h) reached; exiting.`);
      break;
    }
    try { await runOnce(); }
    catch (err) { console.error('Run failed:', err); }
    if (argv.once || config.RUN_ONCE) break;
    console.log(`Sleeping ${config.POLL_SECONDS}s...`);
    await sleep(config.POLL_SECONDS * 1000);
  } while (true);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
