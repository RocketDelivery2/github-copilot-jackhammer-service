# JH-R018-CODEX — QA & PR #294 Independent Acceptance
TASK_ID: JH-R018-CODEX

**Repository:** RocketDelivery2/github-copilot-jackhammer-service\
**Mode:** Read-only security review plus report publication\
**Review date:** 2026-12-04 UTC\
**PR #310 expected/current head:** f1c862a99e00eb64d2147355f1cf312be3f13bb0\
**PR #294 expected/current head:** c5b8dfba9edf99b374789c594959992d0090bbbf\
**Expected/current main:** cb97f9330c4a370630460a6191822fdadb14bc58

## Refreshed state

**VERIFIED:** Main, PR #310, and PR #294 all match their expected SHAs. Both PRs are OPEN and DRAFT. PR #310 changes seven files: the workflow, README, package script, network guard and its test, offline runner, and offline acceptance tests. PR #294 remains at the previously reviewed head and file set; no new handler tests were added after R017.

**VERIFIED:** Issue #297 remains open with no new comments. The operator-approval/history-reconciliation proposal remains the R014 summary supplied in the task and prior R017 analysis; I found no newer Grok contract in the issue.

**VERIFIED:** The active checkout is still on feat/knights-round-one at a10a582e0fb6b550ab98d48afcc22458182a5bf4 with pre-existing dirty and untracked files. Review evidence came from the exact remote refs. I did not alter that checkout.

## Track A — Offline QA PR #310

### Verdict: CHANGES_REQUESTED

The test fixture scope is appropriately non-production: no production CLI or GitHub mutation adapter is called, provider fixtures use injected fake adapters, IDs and clocks are fixed, and the report avoids raw test output. The README also states that dependency installation and the network guard are not an OS-level sandbox. Those scope statements are useful and should remain.

The following corrections are needed before accepting this lane as an offline-QA qualification:

1. **A standard Node DNS route bypasses the guard.** offline-network-guard.mjs replaces dns module functions and dns.promises functions at lines 153–172, but does not wrap methods on dns.Resolver.prototype or dns.promises.Resolver.prototype. Node 22 documents Resolver as an independent network DNS resolver. The test only checks dns.lookup and dns.promises.lookup at offline-network-guard.test.mjs:12–29, 45–46. Add blockers for the resolver classes and all network query methods supported by Node 22 (including resolveTlsa where available), then add negative tests that prove resolver calls are blocked before packets are sent. The existing loopback and fetch probes do not cover this API.

2. **PR-controlled code runs while checkout credentials remain persisted.** offline-qa.yml:23–26 uses actions/checkout@v4 without persist-credentials:false. The checkout v4 action defaults that option to true and stores the token in local Git configuration until post-job cleanup. The subsequent npm ci and PR-supplied test process can read that configuration, and a child process or unpatched transport can use the read-scoped token. contents:read limits authority but does not make the credential absent. Since later steps only need local Git inspection, set persist-credentials:false and verify the credential is unavailable before installing/running PR code. [actions/checkout v4 credential behavior](https://github.com/actions/checkout/blob/v4/README.md#persist-credentials)

3. **The report labels inferred fixture scope as process-wide observed counts.** run-offline-qa.mjs:126–130 derives realProviderCallsObserved=0 from a single production-registry counter plus the Node guard’s unanticipated-attempt count. That is not a complete provider-call observation. In offline-acceptance.test.ts:52 githubWritesObserved starts at zero and is never incremented; lines 218–221 infer noWritePortsExposed from method-name matching, and lines 254–255 assert the constant zero. The report then publishes these as observed counts at run-offline-qa.mjs:154–170. The adjacent scope and qualification text narrows the claim, but the field names remain stronger than the evidence. Rename them to clearly scoped fixture statements (for example, “no production registry selection in instrumented fixture” and “no GitHub write port supplied to this fixture”), or instrument every relevant call boundary before calling them observed counts.

4. **The persistent manifest path is predictable and follows symlinks.** run-offline-qa.mjs:190–193 writes to os.tmpdir()/jackhammer-offline-qa/report-<source SHA>.json after mkdir({recursive:true}); writeFile uses its default truncating behavior. On a shared temporary directory, a pre-created report symlink can redirect the write. Use a private, unique directory created for the report and exclusive/no-follow creation; add a test that a pre-existing path cannot redirect or overwrite a target file. The temporary metrics directory already uses mkdtemp; the persistent report should receive comparable protection.

5. **Test the runner’s own failure gates.** The new acceptance tests cover the happy path and selected negative provider/charter cases, but there is no direct runner test proving missing or malformed metrics, missing TAP totals, child failure/output overflow, stale or invalid source SHA, and dirty worktree all produce a failing result. Add focused fake-child or injected-runner tests for those paths and verify the manifest does not claim success.

### Verified scope and residual limitations

- **VERIFIED:** The workflow grants contents:read only and runs Node 22 on Windows and Ubuntu. It installs with npm ci/npm.cmd ci before invoking the guard. README.md:110–115 explicitly says bootstrap/install use network and the guard is not an OS-level sandbox.
- **VERIFIED:** The child test environment is allowlisted at run-offline-qa.mjs:206–220; it passes PATH, NODE_ENV, the guard, the metrics path, and selected OS temp/system variables, but not provider API keys or GITHUB_TOKEN environment variables. Node test children inherit the guard through NODE_OPTIONS. The current listed test files inject fake provider clients and do not call the production provider integration.
- **LIMITATION:** Native programs or other unpatched transports spawned by a test are not blocked by this JavaScript guard. The README discloses this, so Q1 must be described as a Node-API-instrumented mock lane, not as an OS network sandbox. The current workflow’s checkout token issue above still needs correction.
- **LIMITATION:** The current fixed test list does not import src/config.ts, but the runner does not override DOTENV_CONFIG_PATH and runs children with cwd=repository root. Since config.ts imports dotenv/config, future selected tests could load a local .env file. Set an empty/controlled dotenv path in the sanitized child environment if the no-credentials property must hold for future test additions too.
- **VERIFIED:** The JSON report contains source commit, platform, test totals, fixed scenario IDs, counters, gate outcomes, and qualification text; it omits captured stdout/stderr and raw provider responses. The canary is checked for redaction. The printed QA_REPORT_PATH can expose the local temp path in a local run, but the JSON manifest itself is sanitized.
- **VERIFIED:** Fixture run IDs, scenario IDs, and fake clocks are fixed. The source SHA is resolved and checked before/after; CI reports the PR head as sourceCommitSha and the merge checkout as checkedOutCommitSha. The observed local-IPC and blocked-socket-shape counts are informational rather than pass/fail gates and may vary by OS/runtime.

### Exact-head CI evidence

**VERIFIED:** Both exact-head offline-qa matrix jobs completed successfully at f1c862a99e00eb64d2147355f1cf312be3f13bb0. Windows and Ubuntu each report 107 tests passed, 0 failed, 0 skipped, and all eight required scenarios passed. [Offline QA workflow run](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/actions/runs/47274820122)

**VERIFIED:** The exact-head test-and-build job passed all steps: 533 tests across 75 suites, 0 failed, 0 skipped; build and lint succeeded. [Test/build/lint run](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/actions/runs/47274820184)

**VERIFIED:** CodeQL, GitHub Advanced Security, architecture/performance, engineering quality, and approve-and-merge eligibility checks passed. open-pr-on-branch was skipped. The eligibility check is not an approval or merge authorization. The logs include non-failing Node action-runtime/punycode deprecation warnings; no job startup failure was observed at this SHA.

## Track B — PR #294

### Verdict: CHANGES_REQUESTED

**VERIFIED:** PR #294 is unchanged at c5b8dfba9edf99b374789c594959992d0090bbbf. The R017 test-only finding remains unresolved: the single runtime test covers an open PR with green checks and DRY_RUN=true, but does not exercise the extracted handler’s merged, closed, pending, failed-check, continuation, or merge-failure branches. The fake completeActiveWork does not verify the production close/delete guards.

**VERIFIED behavior:** An already-merged PR is reconciled locally even in dry run; that is appropriate because GitHub already reports merged=true. The production completion function records that observed state and clears active work. Its issue-close and branch-delete calls are guarded by DRY_RUN. A closed-unmerged PR records a local error and clears active work. Pending checks preserve active work. Failed checks and continuation branches retain their local outcome recording while dry run suppresses comments and continuation-provider calls. The open/pass dry-run path suppresses approve/merge/completion and leaves active work and the queue intact.

**Required changes:** Add direct tests for (1) already-merged dry-run with zero production close/delete calls while local reconciliation occurs, (2) closed-unmerged and pending checks, (3) continuation and failed-check paths with zero provider/comment calls under dry run, and (4) merge API throw with no success completion or queue advancement. These are scoped regression tests; no source behavior regression from extraction was found.

**PRE-EXISTING / OUT OF SCOPE:** mergePR still discards GitHub’s returned merged boolean. A non-throwing response with merged=false can still be recorded as successful outside dry run. This remains a separate merge-result/JH-SAFE-001 correction, not a regression introduced by this narrow DRY_RUN PR. Keep automated merging disabled until its own fix is accepted.

**VERIFIED CI:** Exact-head test-and-build passed at PR #294’s unchanged SHA: 528 tests, 76 suites, 0 failures/skips; build and lint succeeded. CodeQL, security, architecture, and quality checks passed. PR remains OPEN/DRAFT. [PR #294](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/pull/294)

## Track C — Issue #297: one-host Q2 and multi-host Q3/Q4

### Verdict: CHANGES_REQUIRED for live publication

**VERIFIED:** Current main still has no admission boundary between model-generated tasks and issue creation. The baseline path calls ensureLabels before the DRY_RUN issue guard; a missing label can cause a GitHub write during dry run. Current taskHash is truncated and omits several published fields. GitHub search/history is not a transactional uniqueness or consumption ledger.

**ADJUDICATION:** Operator approval plus GitHub history reconciliation alone is not safe for live Q2 issue creation, even on one host. A single-host deployment can reduce concurrent publishers, but it does not solve approval replay or a crash/timeout after issues.create. A bounded/since-filtered history query cannot prove absence, and issue-body fingerprints can be forged. A lost create response must enter UNKNOWN and must not trigger a blind retry.

**Q2 minimum:** Dry-run or fake-only staging is acceptable. Before one-host live writes, require a durable local ledger that atomically reserves/consumes the approval nonce before the API call, plus an enforced exclusive process lock and manual recovery for ambiguous create outcomes. Bind the approval to numeric repository ID, exact snapshot commit, full canonical published-task fingerprint, action, expiry/revocation epoch, and publisher authority. A static environment digest provides integrity only if its control plane is independent of the repo/task writer.

**Q3/Q4 minimum:** Yes, a shared durable atomic reservation/uniqueness mechanism is a prerequisite for a multi-process or multi-host at-most-one guarantee. A per-host lock or one shared bot login does not coordinate publishers. GitHub history remains reconciliation evidence, not the authority for uniqueness. Do not claim exactly-once publication.

## Track D — Status publication

**AUTHORIZED:** The reporting branch was absent both locally and remotely at the pre-publication check. I will create it in an isolated worktree from current main and publish only:
- agent-reports/codex/latest.md (R018)
- agent-reports/codex/history/<UTC>-JH-R017-CODEX-ACCEPTANCE.md (R017 backfill)
- agent-reports/codex/history/<UTC>-JH-R018-CODEX-QA-PR294.md (R018 archive)

No main, PR source, or other agent report will be changed. The exact status commit and push result are returned separately because a file cannot self-reference its own Git commit hash.

## Return fields

**PR310_SHA:** f1c862a99e00eb64d2147355f1cf312be3f13bb0\
**PR310_VERDICT:** CHANGES_REQUESTED\
**PR310_BLOCKERS:** DNS Resolver/resolveTlsa bypass; checkout v4 credentials remain persisted while PR code runs; provider/GitHub “observed zero” metrics overstate their fixture scope; predictable symlink-following manifest output; missing runner-failure-gate tests.\
**PR294_SHA:** c5b8dfba9edf99b374789c594959992d0090bbbf\
**PR294_VERDICT:** CHANGES_REQUESTED\
**PR294_REQUIRED_CHANGES:** Add merged dry-run completion close/delete, closed/pending, dry-run continuation/failed-check, and merge-throw regression tests. No production source correction for the narrow extraction was identified.\
**ISSUE297_VERDICT:** CHANGES_REQUIRED for live issue writes; dry-run/mock one-host Q2 staging only. Durable local reservation is needed before Q2 live publication; shared durable reservation is required for Q3/Q4 multi-publisher guarantees.\
**QA_ACCEPTANCE_TESTS:** Resolver-based DNS denial; credential absence after checkout; scoped metric semantics; safe report-path creation; runner fail-closed tests for malformed metrics/TAP, child failure, source-SHA and worktree gates; Windows and Ubuntu exact-head runs.\
**STATUS_COMMIT:** Returned in the final publication status; omitted from this file to avoid self-reference.\
**NEXT_RECOMMENDATION:** Fix PR #310 blockers before treating its manifest as offline-QA evidence; retain PR #294’s test-only request; keep live Issue #297 publication disabled until the one-host durable reservation and ambiguous-outcome contract is in place.

## Source references

- [PR #310 full diff](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/pull/310/files)
- [PR #310 workflow](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/f1c862a99e00eb64d2147355f1cf312be3f13bb0/.github/workflows/offline-qa.yml#L23-L52)
- [Network guard DNS patch list](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/f1c862a99e00eb64d2147355f1cf312be3f13bb0/scripts/offline-network-guard.mjs#L142-L175)
- [Network guard tests](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/f1c862a99e00eb64d2147355f1cf312be3f13bb0/scripts/offline-network-guard.test.mjs#L12-L56)
- [Offline runner metrics, report path, and child environment](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/f1c862a99e00eb64d2147355f1cf312be3f13bb0/scripts/run-offline-qa.mjs#L86-L111)
- [Offline runner report output](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/f1c862a99e00eb64d2147355f1cf312be3f13bb0/scripts/run-offline-qa.mjs#L126-L196)
- [Offline runner child environment](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/f1c862a99e00eb64d2147355f1cf312be3f13bb0/scripts/run-offline-qa.mjs#L206-L235)
- [Offline fixture metrics and GitHub port claim](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/f1c862a99e00eb64d2147355f1cf312be3f13bb0/src/qa/offline-acceptance.test.ts#L41-L55)
- [PR #294 linked handler and regression test](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/c5b8dfba9edf99b374789c594959992d0090bbbf/src/linked-pr-runtime.ts#L45-L139)
- [PR #294 only handler test](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/c5b8dfba9edf99b374789c594959992d0090bbbf/src/__tests__/linked-pr-runtime.test.ts#L10-L115)
- [PR #294 completion close/delete guards](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/blob/c5b8dfba9edf99b374789c594959992d0090bbbf/src/index.ts#L141-L155)
- [Node.js v22 DNS Resolver docs](https://nodejs.org/download/release/latest-jod/docs/api/dns.html#class-dnsresolver)
- [actions/checkout v4 persist-credentials docs](https://github.com/actions/checkout/blob/v4/README.md#persist-credentials)

**NOT PERFORMED:** No source edits, local tests/build/lint, production provider calls, GitHub approvals, merges, issue writes, or deployment. GitHub queries in this review were read-only. Only the three authorized status-report files will be committed and pushed on the reporting branch.
