# Jackhammer Commander v0.9.9 — sealed host evidence and role observation candidate

Immutable baseline v0.9.8 SHA-256 `48F98F9D818D25E3DD0EE830D4CA356AB00730530474311A4857F613C68A823B`. This release does not authorize provider execution, credential decryption, account changes, repository mutations or Commander-cycle advancement. Production gate unchanged.

## New contracts

- `evidence099.mjs`: reopen exactly nine bounded, single-link observation JSON files and compare their canonical digests to the signed host claim; validate exact schema, release/deployment/challenge, SID map, evidence semantics and cross-record consumption binding. Reject extraneous/missing files and inconsistent claims. These normalized observations remain claims; a matching digest does not prove a trusted collector or host qualification.
- `inspect-runtime`: separately pinned raw policy and static Windows observation files, compared to actual runtime inventory and bytes. Does not execute provider binaries, revalidate Authenticode, inspect loaded modules or infer publisher trust. Use `Qualify-Runtime098.ps1` for separately reviewed static Windows qualification, not synthetic signer hashes.
- `inspect-roles`: reopen five actual admin-collected role observation receipts, compare separately retained raw hashes/challenges and exact role/SID/manifest/pipe/proof fields. Output remains `ROLE_RECEIPTS_MATCH_ONLY`. It cannot establish actual role-isolated broker execution.
- `recoverConsumed099`: verify signed approval and matching retained consumption digest before considering terminal evidence. With no terminal pin, return `CONSUMED_UNANCHORED_NO_REPLAY`, never settle or resume. With a terminal pin, invoke existing authenticated recovery; recheck consumption after terminal recovery. This does not prevent rollback of all stores before dispatch. The fixture retains both pins locally; actual external custody is an operational prerequisite. No guaranteed power-loss transaction.
- `publishJson`: remove own pending temp file after write/fsync failure as well as link collision; crash-abandoned temps still block rather than get silently cleaned.

## CLI (Node >=22, absolute canonical paths)

`node live-integration/run099.mjs fixture <evidence-file> <new-run-root> <new-authority-root> <release-sha256> <node-sha256> <native-helper-path-or-none-on-Linux>`

`node live-integration/run099.mjs inspect <run-root> <authority-root> <public-authority-pin> <retained-consumption-digest> <retained-terminal-digest-or-none>`

`node live-integration/run099.mjs inspect-host <signed-claim-file> <policy-file> <canonical-policy-digest> <artifact-directory>`

`node live-integration/run099.mjs inspect-runtime <runtime-root> <codex.exe-or-copilot.exe> <policy-file> <raw-policy-sha256> <static-observation-file> <raw-observation-sha256>`

`node live-integration/run099.mjs inspect-roles <receipt-directory> <policy-file> <canonical-policy-digest>`

Role receipt policy exact fields: `manifestHash`, `releaseManifestHash`, `identities` (five existing SIDs), `receipts` (five entries, each `{file,hash,challenge}`). Hash is raw file SHA-256; canonical policy digest uses `src/policy.mjs` digest. Normalized host evidence contract fields are documented directly in `evidence099.mjs` and test fixtures. Test fixture values are NOT actual host evidence. All CLI operations are offline. A recovery without terminal digest deliberately reports only consumed/no-replay, even if a terminal record exists.

## Windows installation and manual role observation

Use the matching independently hash-pinned inline bootstrap in elevated Windows PowerShell 5.1 x64. It creates a new protected stage, verifies the packaged bootstrap and release inventory, verifies prior v0.9.1 deployment evidence with the existing bounded Job Object launcher, runs eight synthetic broker dispatches and verifies recovery in a separate process. Existing accounts, credentials, deployments and monitoring are untouched. An additional new ProgramData role probe kit contains only the two role-readable, admin-owned files `RolePipe099.cs`, `Respond-Role099.ps1`, protected with existing role SID ACLs. No accounts are logged in by installation. The installer prints stage, deployment root/hash, role kit, authority pin, consumption/terminal pins and audit head. Retain pins independently. Never upload recovery key or private material.

After successful Windows installation, role probes are optional manual qualification steps, not part of the eight broker dispatches. From the protected release in an elevated PowerShell 5.1 window, set process policy RemoteSigned if permitted, verify the release-manifest hash and script against it, then invoke `Observe-Role099.ps1 -Root <printed-deployment-root> -ManifestHash <printed-deployment-manifest-hash> -Role operator -Kit <printed-role-kit> -ReleaseManifestHash <pinned-v099-release-manifest-hash>`. Restore prior process policy afterward. The server prints a fresh pipe name, challenge, expected SID, client script hash, source hash and command. In an already authenticated standard role session, verify client script hash independently and run the printed client command under permitted RemoteSigned policy. If no such session is available, stop; no password reset/retrieval or automatic logon is authorized. Repeat separately for commander, copilot, codex, reviewer. The server bounds connection/read/write time, rejects wrong/privileged/network token, observes kernel impersonation token (not a supplied SID string), validates a fresh synthetic RSA signing challenge and writes a new admin-only receipt. Client generates ephemeral RSA key material, exercises CurrentUser DPAPI protect/unprotect only on that material, clears byte arrays, and sends only public key and signature. No persistent signing vault. Server can verify possession, not the client's use of DPAPI; its receipt explicitly sets `dpapiCustodyIndependentlyVerified=false`. No remote authentication or durable signing-key custody claim. No role secrets are accessed. Manual token probes do not run actual broker dispatches under five independent role accounts. The inherited Job Object runtime is reused, not rebuilt. Keep live execution sealed.

## Verification boundaries

Linux Node 22 build and regression tests only. Windows PowerShell/C# compilation and Windows named-pipe, DPAPI, ACL and Job Object semantics remain unverified. No Windows host or actual publisher pins were available. Current trust model assumes independently protected inputs, Windows host admin trust, and external retention of pins; source tests do not prove those operational assumptions. No actual provider authentication, egress, module loading, durable independent authority service, power-loss qualification or production role isolation. A new production gate requires separate explicit authorization and independent acceptance; this release has no configuration bypass.
