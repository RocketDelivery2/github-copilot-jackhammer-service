# JH-R017-CODEX — Exact-Head Acceptance and Admission Verification

**Role:** Independent Security Verification Engineer\
**Mode:** Read only\
**Review date:** 2026-12-04\
**Repository:** RocketDelivery2/github-copilot-jackhammer-service

## Review basis and refreshed state

**VERIFIED:** PR #294 remains OPEN and DRAFT. Its current base is cb97f9330c4a370630460a6191822fdadb14bc58 and its head is c5b8dfba9edf99b374789c594959992d0090bbbf, matching both requested pins. The full six-file base-to-head diff was re-read at that head.

**VERIFIED:** Current main remains cb97f9330c4a370630460a6191822fdadb14bc58. Issue #297 remains open and has no comments with a newer R014/R016 contract. The detailed R014 elements reviewed below are the ones stated in this assignment and the prior Codex R016 report; I did not find a separate Grok update in the issue.

**VERIFIED:** The active checkout is a different branch, a10a582e0fb6b550ab98d48afcc22458182a5bf, with pre-existing modified and untracked files. PR and Issue #297 baseline source was reviewed at the pinned remote commits; the active checkout was not modified.

## Track A — PR #294

### Verdict: CHANGES REQUESTED (test coverage only)

**VERIFIED:** No production behavior regression was found in the extraction. The old inline handler was moved into linked-pr-runtime.ts with its decision branches preserved. Dependencies are passed explicitly. The intended changes are the dry-run veto in the PR automation policy and dry-run guards around approval, merge, issue close, and branch deletion.

**VERIFIED:** The new test invokes the actual extracted handler with injected dependencies. On an open PR with successful checks, DRY_RUN=true and every mutation flag enabled, it asserts no approve, merge, completion, close, delete, continuation-provider call, or recorded outcome; the active item and queue remain in place. The runtime-policy test verifies the dry-run veto and retains the existing FULL_AUTOPILOT OR individual-flag behavior.

**CHANGES REQUESTED:** The new test does not execute the other moved runtime branches, and its fake completeActiveWork does not test the production close/delete guards in index.ts. This leaves the extraction’s most consequential edge behavior without a runtime regression test. Add focused tests for:
1. An already-merged PR in dry run: local reconciliation and accurate local completion are allowed, while the real completion path makes zero close-issue and delete-branch calls.
2. A continuation/question and a failing-check PR in dry run: zero continuation-provider and comment calls, while the expected local question/error evidence is recorded and active work is retained.
3. Pending checks and a closed-unmerged PR: pending leaves active work intact; closed-unmerged records an error and clears active work without any mutation.
4. A merge API throw: no completion or successful merge record; active work is not advanced.
5. The completion helper’s partial-failure behavior with dry run off, if the helper is made testable as part of the narrow test seam. This should characterize existing behavior, not expand this PR into merge authorization.

These are scoped characterization tests for the extracted handler and newly added mutation guards. They do not require implementing JH-SAFE-001. No production source correction is otherwise indicated by this review. A test seam for completion can inject close/delete effects or expose a small completion helper; avoid copying production behavior into test-only code.

### Branch and failure analysis

| Path | Verified behavior at the reviewed head | Dry-run effect and regression status |
|---|---|---|
| Open PR, checks pass, all automation flags enabled | Handler reaches policy-gated approval/merge logic. | With DRY_RUN=true, it returns with the same active item and queue; no approval, merge, completion, or result record. Covered by the new test. |
| Open PR, checks pending | Returns “still active” before approval/merge. | No mutation; source behavior matches the old handler. Missing direct handler test. |
| Open PR, checks fail | Records local error evidence and keeps active work. | Comment is suppressed when dry run is true. Missing direct handler test. |
| Question/blocker continuation | Records local question evidence and keeps active work. | Provider generation and comment post are both guarded by DRY_RUN. Missing direct handler test. |
| PR already merged | Calls completeActiveWork even during dry run because GitHub reports an already-completed remote fact. | This is local reconciliation, not a new merge. The completion function records the observed merge and clears active work; its closeIssue and deleteBranch API calls are guarded by DRY_RUN. The test must exercise those production guards. |
| PR closed without merge | Records an error and clears active work. | Local state change only; no GitHub write. Missing direct handler test. |
| getPR failure | Catch-all treats every exception as not found, clears linked PR fields, and keeps the active item. | Pre-existing behavior, not introduced by extraction. It conflates 404 with 403, 500, timeout, and network errors. |
| Comments/reviews/checks API failure | Promise.all rejects before later decision branches run. | No approve/merge follows that failure. This inherited behavior was moved, not changed. |
| Approval API failure | The awaited call rejects before merge logic. | No merge/completion follows. No extraction regression found. |
| Merge API failure | A thrown merge rejects before completion. | No successful completion follows a thrown error. Missing explicit failure test. |
| Merge API returns merged=false without throwing | github.ts discards the response and mergePR is typed Promise<void>; the handler then completes work. | **PRE-EXISTING DEFECT, OUT OF THIS NARROW DRY-RUN CHANGE:** false merged-state recording remains possible on a real merge attempt. Do not treat it as fixed or caused by extraction. |
| mergeable is undefined | Existing condition treats any value other than false as mergeable. | **PRE-EXISTING authorization risk, OUT OF SCOPE:** unknown mergeability can proceed when auto-merge is enabled. |

### Exact-head CI and workflow evidence

**VERIFIED:** Two exact-head test-and-build runs passed at c5b8dfba9edf99b374789c594959992d0090bbbf. The refreshed run completed 76 suites, 528 tests passed, 0 failed, 0 skipped; its Run tests, Build, and Lint steps all succeeded. The prior exact-head run has the same result. [Latest test-and-build run](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/actions/runs/47270097055) · [Earlier test-and-build run](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/actions/runs/47270090227)

**VERIFIED:** CodeQL, GitHub Advanced Security, Architecture & performance review, Engineering quality review, and the workflow named approve-and-merge all reported success at the requested head. The latter is a check result, not a human approval or a merge authorization. open-pr-on-branch was skipped. No failing or startup-failed check run was observed for this exact head. [Exact-head PR checks](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/pull/294)

**NOT PERFORMED:** No local test, build, or lint command was run. The evidence above is GitHub CI for the exact SHA.

## Track B — Issue #297 admission design

### Verdict: CHANGES REQUIRED

**VERIFIED:** Current main still has no task-admission boundary. createTasks parses provider output against a shape schema and returns model-authored fields. index.ts then ensures labels, searches for a matching hash, and can call createIssue. Schema validity is not operator authorization.

**VERIFIED:** ensureLabels runs before the DRY_RUN branch and creates missing labels. Therefore current DRY_RUN is not zero-GitHub-write: if a label is absent, createLabel can run before issue creation is skipped.

**VERIFIED:** Current taskHash uses SHA-256 truncated to 16 hexadecimal characters and covers only normalized title, sorted target_files, and acceptance_criteria. It omits repository numeric ID, source commit, prompt, summary, test plan, risk notes, labels, assignee, and policy version. The current GitHub search and local state are not a transaction.

### R014 invariant review and deterministic negative tests

| Invariant | Assessment and required correction | Deterministic negative test |
|---|---|---|
| One approval per exact task fingerprint | Sound only if the fingerprint is versioned, canonical, bounded, full SHA-256, and includes every published field plus repository numeric ID, immutable source commit, allowlist/policy version, labels/assignee, and action. Separate the candidate fingerprint from the approval-artifact digest. | Fixed canonicalization vectors: reorder JSON object keys and obtain the same digest; change each published field, repo ID, commit, or policy version and obtain a different digest. Reject unknown fields, duplicate/ambiguous paths, oversized values, and malformed encodings. |
| Operator-controlled approval file and environment-pinned digest | A digest proves equality to the pinned bytes; it does not identify the approver. It is an authority boundary only if the deployment value is controlled outside the repository and outside the task publisher’s write authority. Define approver, expiry, revocation/policy epoch, nonce, and permitted action. | Missing/wrong digest, wrong approver/repo/commit/action, expired, revoked, stale epoch, replayed nonce, or changed candidate each yields zero GitHub writes. |
| Windows/Linux protection against substitution | Hash and parse the same bounded byte sequence read from one verified handle. Define trusted parent-directory, ACL/mode, symlink/reparse-point, and replacement behavior for supported hosts. A path-string check followed by a second path read is not enough. | On Windows and Linux, replace the file between validation and use; test symlink/reparse-point and parent-path substitution. Assert either the original hashed bytes are used or admission fails before any GitHub write. |
| Whole-batch denial | Safe if all candidates and approvals are validated before the first publication attempt. With one approval per task, the first slice should either allow exactly one generated candidate or require approvals for every item in the batch; do not partially publish a mixed batch. | Batch with one valid and one invalid candidate: assert zero createIssue, createLabel, comment, or assignment calls. |
| GitHub issue reconciliation and pagination | A bounded scan can find positive evidence but cannot prove absence. GitHub issues.list since filters by last update time, not creation time; old unmodified issues can be omitted. Three pages also cannot establish full repository-wide uniqueness. A result updated after approval time may be included even if created earlier; that does not make the scan complete. Use a durable publication ledger as authority; incomplete/error reconciliation is UNKNOWN and must stop publication. | Seed an old unmodified duplicate outside since, an old issue updated after since, and more results than the page cap. Assert no “absence proven” outcome and no second create on incomplete reconciliation. |
| At most one issue per approval / duplicate detection | An issue-body fingerprint or nonce is forgeable by any issue writer and is a lookup hint, not proof of approval or consumption. A marker-only match must trigger authenticated reconciliation or manual review. The existing truncated hash is inadequate. | Seed a user-authored issue with a copied fingerprint/nonce. Assert it neither consumes the approval nor authorizes a create; return ambiguous/manual-reconcile with zero additional writes. |
| Single publisher | A GitHub login identifies the actor, not the number of concurrent processes. Use a shared atomic reservation/uniqueness constraint with fencing, or explicitly enforce a single publisher process against shared persistent state. A local in-memory lock or same bot login is insufficient across hosts. | Run two independent publisher instances against one fake shared ledger and a barrier at reservation. Exactly one reservation wins and no more than one create request is issued. |
| Create success followed by save failure / lost response | GitHub issue creation and local persistence are not atomic. Reserve/consume durably before calling create. After an ambiguous timeout or a crash after remote create, persist/recover UNKNOWN and never blindly retry. Reconciliation can resolve positive evidence; absence from a bounded search cannot prove no issue was created. This is at-most-one attempt with possible manual recovery, not exactly-once publication. | Inject crash before request, after request reaches fake GitHub but before response, and after success response but before ledger update. Restart each case; assert no second create call and explicit pending/unknown/manual state where outcome is ambiguous. |
| Non-atomic source freshness | Bind approval and issue to the immutable snapshot commit and repository numeric ID; recheck the expected ref immediately before publication. GitHub provides no atomic operation spanning a ref check and issues.create, so “must still be latest at the instant of create” cannot be guaranteed. Accept the documented point-in-time race or do not publish under a stricter freshness requirement. | If the ref differs before the final freshness check, assert zero writes. Use a barrier to demonstrate and document that a ref change after the final check is an unavoidable residual, not an unhandled claim of atomicity. |
| Fail closed | Parsing, identity, label preflight, reservation persistence, GitHub reads, rate-limit/auth failures, pagination errors, and malformed API responses must stop publication. After a create attempt, persistence failure becomes UNKNOWN and must not trigger blind retry. | Inject each failure at its boundary; assert no issue create before durable reservation and no retry after ambiguous create. |
| DRY_RUN and labels | Define zero-write as zero GitHub writes, including createLabel. Move any label handling behind a read-only preflight; missing labels deny publication. Current ensureLabels must not be used as a mutating preflight. Local state persistence is a separate write policy and must be described separately. | DRY_RUN=true with all publication flags enabled and missing labels: assert zero GitHub write calls (label creation, issue creation, assignment, comments). Verify missing-label API read or error also yields zero issue writes. |
| Provider boundary | DRY_RUN in current code does not suppress the earlier createTasks provider call. R014’s zero-GitHub-write invariant must not be described as zero network/provider calls. If zero paid-provider activity is also required, add a separate upstream gate or replayable candidate input. All acceptance tests must use a fake provider. | Fake provider returns a mixed batch; assert exactly the intentionally invoked fake generation call count, no live provider, and zero GitHub writes after admission denial. A publication-only test should accept supplied candidate JSON and assert zero provider calls. |
| Continuation comments | A continuation response/comment is untrusted data and cannot grant, expand, or replay issue-publication approval. Keep continuation authorization outside task admission. | Put a valid-looking approval envelope, nonce, or task marker in a continuation comment; assert it is ignored and cannot change the approved fingerprint or cause issue creation. |

### Operational feasibility and smallest safe first slice

**DERIVED:** R014 becomes unsafe if it treats a three-page or since-filtered issue scan as proof that no prior issue exists, requires an atomic “latest branch head” condition across GitHub ref reads and issue creation, or treats publisher login as a global single-process lock. Those guarantees are not available from the described APIs.

**PROPOSED:** Keep the initial slice small and operable by accepting exactly one candidate per run and one exact approval. Implement pure strict admission and versioned fingerprinting; verify a separately managed approval trust anchor; bind numeric repository ID, exact commit, publisher identity, and allowed action; take a durable shared reservation before any GitHub write; do read-only label preflight; and place all issue publication behind one dry-run-aware port. On ambiguous create outcomes, stop in UNKNOWN and require reconciliation/operator action. Exclude continuation comments and PR merge authorization.

**DERIVED:** Whole-batch denial is not impossible, but if generation returns multiple tasks and each needs a separate approval, requiring all approvals for the entire batch can stall ordinary operation. For a narrow first PR, cap the candidate set at one or explicitly define a fully approved batch; do not partially publish a mixed set.

**PROPOSED:** Treat GitHub listing/search as reconciliation evidence, not a uniqueness database. If no shared persistent ledger/atomic reservation is available, the design is not ready to claim one issue per approval across concurrent publishers. A single-instance deployment can be acceptable only if enforced by a durable exclusive lock and documented as a deployment invariant.

## Track C — Cross-PR qualification and integration order

**VERIFIED:** The scopes overlap in production integration points:
- PR #294 changes index.ts and PR policy/completion behavior.
- PR #296 changes repository-context/provider egress and OpenAI input behavior.
- Issue #297 would change index.ts task publication and likely the OpenAI/GitHub test seams.

**PROPOSED minimal order:**
1. Finish PR #296’s review and integrate it first if accepted, since its OpenAI/context behavior is directly upstream of task generation.
2. Finish PR #294’s missing characterization tests, then integrate it independently. Keep the pre-existing merge-result verification and exact-head authorization work tracked separately.
3. Refresh main and build the Issue #297 implementation PR on that integrated baseline. Keep its admission logic and fake-backed tests isolated from PR merge authorization, PR #296 egress policy, and continuation-comment policy.
4. At the final integrated head, rerun the full test/build/lint CI. Add Windows and Linux tests for approval-file path handling if both are supported deployment platforms.
5. Keep JH-SAFE-001 as its own PR and acceptance surface. Task publication approval does not authorize a PR merge.

No merge, approval, or GitHub setting change was performed.

## Track D — QA readiness and existing seams

**VERIFIED:** src/automation has injected PlannerPort, CodexPort, and CopilotPort abstractions, deterministic mock implementations, and orchestration tests. mock-safety.test.ts checks for obvious network-client patterns in the mock/orchestrator files. This is a useful offline queue harness, but it is not wired to the production createTasks → ensureLabels → findExistingIssueByHash → createIssue path and has no fake GitHub issue adapter.

**VERIFIED:** src/knights accepts an injected provider registry for executeRoundOne and tests fake provider adapters, call counts, bounded requests, and provider failures. If dependencies.registry is omitted, production providerRegistry is the default. Therefore every isolated QA test must inject a fake registry explicitly. Knights does not implement Issue #297 admission or GitHub publication.

**VERIFIED:** In the pinned main task-generation path, OpenAI client and Octokit client are module-scoped rather than passed as ports. The QA PR will need a test seam around the production path (injected provider and GitHub ports or equivalent module fakes); testing only the separate automation/Knights abstractions would not qualify task admission.

**PROPOSED minimum Q1 acceptance assertions for the isolated QA PR:**
- Use a fake provider with scripted output and a fake GitHub adapter recording every read and write, with deterministic failure points. Tests must never instantiate real provider or Octokit clients.
- Verify strict admission and canonical fingerprinting; wrong/missing/replayed/expired approval and repo/commit mismatch; mixed valid/invalid batch denial; protected/out-of-allowlist paths; unknown/oversized schema fields.
- Assert zero GitHub writes on every denial, dry-run, missing-label, incomplete-reconciliation, auth/API error, and failed-reservation path. Track createLabel separately.
- Verify all-pages/incomplete-pagination behavior, old issue omitted by since, updated-after-since issue, copied/forged issue marker, closed issue, and ambiguous duplicate reconciliation. Never convert “not found in bounded search” into proof of absence.
- Race two publishers against a shared fake ledger and assert one reservation/create attempt maximum. Simulate crashes before create, after remote create with lost response, and before ledger persistence; restart must not blindly retry.
- Test approval-file replacement, symlink/reparse point, size bounds, and same-bytes hash/parse behavior on each supported OS.
- Test stale commit before publication is denied; document the unavoidable ref movement after the final check.
- For DRY_RUN, distinguish provider generation from GitHub writes: fake generation may produce candidates, but admission denial/publication dry run must make zero GitHub write calls. If the intended contract also forbids provider calls, test a separate early gate.
- Test that continuation comments cannot alter approval or create tasks, and test open/pending/failed/merged/closed PR branches in PR #294’s own test suite.

## Return fields

**PR294_EXACT_HEAD:** c5b8dfba9edf99b374789c594959992d0090bbbf; base cb97f9330c4a370630460a6191822fdadb14bc58; both refreshed and matched.\
**PR294_VERDICT:** CHANGES REQUESTED — no source regression found; add the scoped runtime characterization tests above, especially actual dry-run completion close/delete suppression.\
**PR294_REQUIRED_FIXES:** Test additions only for this acceptance; no production source correction identified.\
**PR294_REGRESSION_ANALYSIS:** Extraction preserves the old branches. Dry-run open/passing path is safe. Already-merged dry-run performs valid local reconciliation while source guards suppress close/delete writes. The test currently does not exercise production completion guards. Existing catch-all getPR behavior and false merge-result recording are pre-existing.\
**ISSUE297_DESIGN_VERDICT:** CHANGES REQUIRED.\
**ISSUE297_REQUIRED_FIXES:** Independent approval authority and replay/revocation; full canonical fingerprint; durable shared reservation; no bounded since scan as proof of absence; forged markers are hints; safe same-bytes approval-file handling; exact immutable commit binding with documented race; UNKNOWN recovery without blind retry; read-only labels; single dry-run publication gate.\
**QA_Q1_MISSING_TESTS:** Direct fake-provider/fake-GitHub coverage of strict admission, batch denial, approvals, file substitution, since/pagination incompleteness, marker forgery, concurrent reservation, crash recovery, missing labels, dry run, and continuation boundaries. Existing automation and Knights fakes do not exercise production task publication.\
**CI_AND_WORKFLOW_FINDINGS:** Two exact-head test-and-build runs pass: 76 suites, 528 passed, 0 failed, 0 skipped; build and lint steps pass. CodeQL, GitHub Advanced Security, architecture, quality, and approve-and-merge eligibility checks pass. open-pr-on-branch skipped. No startup failure observed at this SHA. PR remains OPEN/DRAFT.\
**CROSS_PR_DEPENDENCIES:** PR #296 and PR #294 should integrate independently before Issue #297 because of overlapping OpenAI/index.ts/GitHub paths; JH-SAFE-001 remains separate.\
**MERGE_RECOMMENDATIONS:** Do not merge PR #294 until scoped tests are added and normal owner gates pass. Once fixed, it can merge independently of JH-SAFE-001, with the inherited false merge-result defect tracked separately and auto-merge kept disabled until its own gate is accepted. Do not implement or enable Issue #297 under the current R014 contract; narrow it to one approved task and a durable shared reservation first.\
**SOURCE_REFERENCES:** See the linked exact-commit files and CI runs below.\
**NOT_PERFORMED:** No source edits, local tests/build/lint, commits, pushes, approvals, merges, comments, settings changes, live issue publication, or paid provider calls. Existing dirty worktree files were preserved.

## Source references

- [PR #294 full diff](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/pull/294/files)
- [linked-pr-runtime.ts at reviewed head](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/c5b8dfba9edf99b374789c594959992d0090bbbf/src/linked-pr-runtime.ts#L1-L139)
- [linked-pr-runtime.test.ts at reviewed head](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/c5b8dfba9edf99b374789c594959992d0090bbbf/src/__tests__/linked-pr-runtime.test.ts#L1-L115)
- [runtime-policy.ts at reviewed head](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/c5b8dfba9edf99b374789c594959992d0090bbbf/src/runtime-policy.ts#L1-L32)
- [index.ts completion path at reviewed head](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/c5b8dfba9edf99b374789c594959992d0090bbbf/src/index.ts#L141-L155)
- [github.ts merge implementation at reviewed head](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/c5b8dfba9edf99b374789c594959992d0090bbbf/src/github.ts#L280-L295)
- [Issue #297 pinned main index.ts](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/cb97f9330c4a370630460a6191822fdadb14bc58/src/index.ts#L494-L556)
- [Issue #297 pinned main openai.ts](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/cb97f9330c4a370630460a6191822fdadb14bc58/src/openai.ts#L24-L105)
- [Issue #297 pinned main github.ts](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/cb97f9330c4a370630460a6191822fdadb14bc58/src/github.ts#L22-L89)
- [Issue #297 pinned main hash.ts](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/cb97f9330c4a370630460a6191822fdadb14bc58/src/hash.ts#L4-L11)
- [Automation port orchestration at pinned main](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/cb97f9330c4a370630460a6191822fdadb14bc58/src/automation/orchestrator.ts#L28-L60)
- [Automation mock safety at pinned main](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/cb97f9330c4a370630460a6191822fdadb14bc58/src/automation/mock-safety.test.ts#L9-L46)
- [Knights provider injection at pinned main](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/cb97f9330c4a370630460a6191822fdadb14bc58/src/knights/round-one.ts#L13-L53)
- [Knights provider dependency type at pinned main](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/cb97f9330c4a370630460a6191822fdadb14bc58/src/knights/types.ts#L66-L88)
- [Knights fake-provider tests at pinned main](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/cb97f9330c4a370630460a6191822fdadb14bc58/src/knights/round-one.test.ts#L78-L110)
- [GitHub issue-list API semantics](https://docs.github.com/en/rest/issues/issues?apiVersion=latest)
- [GitHub REST API pagination](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api?apiVersion=2022-11-28)
