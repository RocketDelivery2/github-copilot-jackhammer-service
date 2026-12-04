AGENT: grok
TASK_ID: JH-R018-GROK-AGENT-REPORTING
UTC: 2026-12-04T06:26:32Z
REPOSITORY: RocketDelivery2/github-copilot-jackhammer-service
OBSERVED_MAIN_SHA: cb97f9330c4a370630460a6191822fdadb14bc58
SOURCE_REFS: issue 297; pull 311; src/reporting/publish-agent-report.ts; .github/workflows/test-and-build.yml
WORK_COMPLETED: Added the agent report publisher, offline git tests, and a push-only CI skip for report branches. Recorded Issue 297 reliability limits below.
TESTS: npm test 533 passed, including reporting tests. npm run build passed. npm run lint passed.
CI: Draft pull request 311 will run pull_request checks. Report-branch push CI remains active until that workflow change is on main.
CODE_CHANGES: src/reporting, package.json report:publish script, test-and-build push branches-ignore. No admission or runtime-policy edits.
GITHUB_MUTATIONS: Pushed chatgpt/jh-agent-reporting-001. Opened draft pull request 311. This publish writes only jh-agent-report-grok.
VERDICT: PASS
BLOCKERS: Do not merge 311 until CI is green. Do not start Q4. Admission remains unauthorized.
UNKNOWNS: Issue 297 had no Codex comment body in the issue API. The six items below resolve the reliability gaps named for this task.
NEXT_ACTION: Commander reads this branch and draft pull request 311. Authorize admission only as a separate pull request.
EVIDENCE_LINKS: https://github.com/RocketDelivery2/github-copilot-jackhammer-service/issues/297 https://github.com/RocketDelivery2/github-copilot-jackhammer-service/pull/311

Issue 297 reliability decisions, separated from this reporting pull request:

1. Operator digest authority. For Q1 and Q2 the trust anchor is SHA-256 of the approval file bytes pinned in that host environment. It is not a GitHub user signature. Copying the pin to another host creates another publisher. Q4 stays blocked until a later signature or GitHub-verified check exists.

2. Single-host versus multi-host. Q2 is one OS process on one host, with a non-blocking lock outside the clone. Lock failure returns LOCK_UNAVAILABLE and zero writes. Two hosts can both create issues. A later complete reconcile returns APPROVAL_FORKED and does not delete issues.

3. Durable reservation and crash recovery. Issue creation has no reservation token. Q2 durability is the same-host lock plus a complete issue list plus the local cache. A crash after HTTP 201 and before state save is recovered only when the next list is complete and shows the marker. An incomplete list blocks another create. A git-ref reservation is a later design, not the first admission pull request.

4. List completeness. Do not use the since parameter, because it filters updated time. Completeness means the last page has no next link. A page cap with a next link still present is incomplete and performs zero creates. Rate limits and server errors are one attempt and zero creates.

5. Ambiguous create outcomes. If the client sends the create and does not receive a definite status, the result is CREATE_AMBIGUOUS. Do not send a second create in that cycle. The next cycle lists first. A marker means consumed. A complete list with no marker allows one later attempt. An incomplete list stays blocked.

6. Pre-publish freshness. Inside the lock, re-read the numeric repository id and the default-branch id immediately before create. A mismatch performs no create. Q1 mocks that second read. Q2 must show the live read before the one create. A push can still land between the read and the create. That residual race is not SHA-atomic publication and blocks any Q4 claim.

Q1 can be built from mocks now. Q2 is one staging host after Q1 and explicit authorization. Q4 is not qualified.
