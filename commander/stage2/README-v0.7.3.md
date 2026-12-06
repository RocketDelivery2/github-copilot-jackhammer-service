# Jackhammer Commander Stage 2 v0.7.3

Execution-policy correction and controlled recovery from a known v0.7.1 early operator seed failure. This is an offline release; all provider and activation seals remain unchanged. See `deployment/DEPLOYMENT.md` and `deployment/RECOVERY.md`.

## v0.7.3 corrective delta

Fix PowerShell 5.1 case-insensitive `$home` / read-only `$HOME` collision in `Assert-EarlyFailure`. The v0.7.2 Windows run reached this guard before recovery approval or new deployment creation. Add a source assignment guard and a Windows unit test exercising the actual workspace-validation loop with mocked filesystem/ACL checks. This does not qualify Windows ACLs, DPAPI or account sessions. All prior recovery gates remain intact. Preserve the v0.7.2 staging tree; use a new protected kit.

## What changed

- COR-001: Fixed child PowerShell uses `-ExecutionPolicy RemoteSigned` with the sanitized environment. No persistent setting changes.
- COR-002: A fixed read-only policy/SID/nonadministrator probe under each dedicated logon runs before any seed. Effective policy must be RemoteSigned; Group Policy retains precedence. Zone.Identifier on protected PowerShell scripts causes rejection, not automatic unblocking. RoleProbe also checks effective policy.
- COR-003: Preserve the original JSON diagnostic, then emit a control-character-stripped excerpt of at most 1500 characters on failure. Output collection is still bounded after collection, not a hostile-child memory cap.
- COR-004/005: Recover only a single verified v0.7.1 operator seed policy failure with no seed output, no other qualification evidence, empty original private workspaces/vaults/mailboxes/config, intact original manifest, ACLs, SIDs, creation records and account descriptions. Corroborate the normal JobRunner exit using account session/profile and process checks. Do not treat this as general termination attestation. No recovery from arbitrary interrupted/unknown runs.
- COR-006: Prepare an administrator-only new deployment root with a fresh ID, same original three account names/SIDs and original account namespace, unchanged runtime/helper bytes, new source manifest, and explicit recovery provenance in layout (covered by the new deployment manifest). Recovery approval binds old and new deployment IDs and manifest hashes, failed run/evidence hash and new source manifest. Write an exclusive claim in old admin-evidence only after approval, never replace original files. Publish role ACLs only on the new root; new qualification refuses missing or inconsistent recovery receipt/claim. New qualification is separately approved.
- COR-007: A case-sensitive 24-hex (96-bit) SHA-256 prefix challenge for recovery/provisioning/qualification, with full digest and canonical payload displayed. Recovery retains full digest in claim/receipt. This is local intent confirmation, not independent identity authentication. Account descriptions retain the original JH071 naming namespace intentionally.
- COR-008: 122 Node tests including eight added recovery/policy regression tests (some source-contract tests); a Windows-only pure PowerShell test verifies canonical payload/digest and local challenge rejection. Windows parsing/alternate-account policy, ACL and DPAPI execution must still be demonstrated locally.

## Boundaries

No account creation or password reset during recovery. The old and new roots share SIDs, not independent OS identity isolation; preserve the old root as quarantined/unqualified. Original evidence remains byte-for-byte, except a new single-use claim file is added beside it. No old vault data copied; unexpected existing data blocks recovery. The original containment script can disable the shared identities for BOTH roots; do not run it casually. A failure after claim creation requires manual review; no automated cleanup/retry. A refusal before claim leaves an administrator-only staged root; retain it. No API calls, agent dispatch, repository publication, Stage 1 changes or cycle advancement. No automatic pilot activation.
