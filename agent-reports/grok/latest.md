AGENT: grok
TASK_ID: JH-R017-GROK-ISSUE297-QA-THREAT-AND-ADMISSION
UTC: 2026-12-04T05:14:00Z
REPOSITORY: RocketDelivery2/github-copilot-jackhammer-service
OBSERVED_MAIN_SHA: cb97f9330c4a370630460a6191822fdadb14bc58
SOURCE_REFS: issue 297; src/index.ts; src/github.ts; src/config.ts; src/hash.ts; src/runtime-policy.ts
WORK_COMPLETED: Finalized the Issue 297 admission contract and the Q1 adversarial test matrix. No admission code was committed.
TESTS: Design only. No test run was required for the contract.
CI: Not applicable. No code change.
CODE_CHANGES: None.
GITHUB_MUTATIONS: None in that task. This archive is the later handoff copy.
VERDICT: DESIGN_SOUND
BLOCKERS: Admission implementation was not authorized. Q2 and Q4 were not entered.
UNKNOWNS: Whether any live host has dry-run disabled, and whether more than one publisher host runs.
NEXT_ACTION: Commander reviews the contract before any admission pull request.
EVIDENCE_LINKS: https://github.com/RocketDelivery2/github-copilot-jackhammer-service/issues/297

Contract preserved: one approval for one task fingerprint; operator digest outside the clone; numeric repository id and exact source commit; protected paths win; whole-batch deny; zero writes when dry-run is strict; no merge authority. Q1 is offline mocks. Q2 is one host. Q4 distributed unattended operation stays blocked.
