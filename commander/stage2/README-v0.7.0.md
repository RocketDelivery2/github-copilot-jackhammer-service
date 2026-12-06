# Jackhammer Commander Stage 2 v0.7.0 — Secure Deployment Preparation (sealed)

Built from SHA-256 verified v0.6.0 archive `6fd449d6eb3e9a1fad62f3c98b0bba648cc840f0f5b0fa1ad9d3dcdc723959cd`. The existing source-level live seals and native helper implementations are unchanged. The previous 91 tests remain included. General limits: five iterations, two hours, proposed $10. Prepared synthetic pilot: two iterations, ten minutes, proposed $1. No live activation, paid inference, agent dispatch, actual account creation, key access, repository modification, push, merge, monitor modification or cycle advancement was performed during development.

## Delivered

- Reviewable PowerShell 5.1 provisioning kit with explicit exact-phrase approval before mutations, new dedicated standard local operator/Commander/Copilot accounts, protected SID ACLs, source and runtime inventory pins, no existing account reuse.
- Read-only canonical runtime pin discovery; copied node/Copilot binary verification; pinned system compiler/PowerShell and compiled preserved native helpers. Does not establish publisher authenticity, complete dependencies or live protocol compatibility.
- Cross-account controlled launch and qualification scripts: actual file open permissions, DPAPI CurrentUser synthetic canary ownership, peer deny checks, mailbox read/write separation, native token SID, trusted-file write denial, runtime version check, protected evidence with manifest/run/SID binding. Actual Windows multi-account tests are not run in development container. This release does not assert cross-account qualification until local execution succeeds.
- Optional sealed credential staging under each provider SID, exact local confirmation, masked input, exclusive DPAPI file write and readback/ACL check. Real credentials not decrypted or used, and not required for offline qualification. No real credentials are generated or acquired.
- Portable manifest/preflight and draft preparation, protected report hash checks, exact run-specific draft receipt and locked broker-launch source. No approval file created; production startup remains sealed. The actual future launcher branch is not executed; only controlled qualification launches are supported by this release.
- Recovery inventory, exact SID-validated optional account disable (separate local approval), no automatic retries, rollback deletion, or unsafe cleanup.

## Start

Use the separately delivered SHA-256-verifying Windows PowerShell 5.1 installer. It installs into a new versioned path, runs all Node tests and the existing native synthetic fixtures, and does not create local accounts. `deployment/DEPLOYMENT.md` gives the ordered local provisioning and qualification procedure; `deployment/RECOVERY.md` describes quarantine and recovery. Review those documents and code before elevated operations. The source manifest must be pinned independently, not trusted solely because it is in the package. `Run-OfflinePilot.ps1` can run on Windows as before; on Linux run `npm test` with Node >=22 and local Git.

## Test evidence and limitations

`evidence/v0.7.0-test-results.txt` records the actual Linux Node 22.16.0 full test run. The 22 new tests include manifest pinning, path/hardlink/junction rejection, exact qualification-report evidence, draft binding, stale mailbox rejection, locked production entrypoints and static review assertions for script gates. Static assertions are not PowerShell runtime or OS security tests. The new Windows scripts were source reviewed, not parsed/executed on Windows in this environment; Windows provisioning, ACL assignment, alternate-account launch, DPAPI and permissions need qualification on the actual machine. Windows account/logon policy, reparse/TOCTOU edge cases, privileged administrator access, dependency trust, egress restrictions, actual Copilot version and protocol and provider billing guarantees remain unqualified. The $1/$10 limits are proposed admission ceilings, not hard billing limits. Separate account testing cannot prove containment against arbitrary hostile processes or privileged admins. Use controlled probes only. The API Commander is separate from the consumer ChatGPT conversation.

**LIVE EXECUTION LOCKED.** No activation switch exists. Even a successful deployment preflight or draft does not authorize real calls, engineering corrections, publication, merges or JH-R019.
