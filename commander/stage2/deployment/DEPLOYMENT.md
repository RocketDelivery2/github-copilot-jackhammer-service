# Jackhammer Commander Stage 2 v0.7.5 — explicit native verification and shared lab mode

Baseline: verified v0.7.4 ZIP SHA-256 `9057afe5416f4eae6d6989a045c8b9e1ab2323c25baa26d3dfe4e9fd00e6a0d5`. The supplied Windows output confirmed provisioning and all three policy plus all three seed probes passed without manual password entry. Operator/verify then failed under strict mode because `$LASTEXITCODE` was undefined. The exact original native command and reason the automatic variable was absent were not captured.

## Corrections
- Replace native SID, ACL, live-seal and Node verification calls in RoleProbe and adjacent credential staging with `ProcessStartInfo`, explicit `Process.ExitCode`, separately captured stdout/stderr, fixed canonical paths, an explicit environment allowlist and bounded wait. Exact live-seal result must be exit 125 and empty streams. A launch error is reported directly instead of interpreting a missing or stale automatic variable. Output bounds are checked after collection; this is not a general hostile-process sandbox.
- Run real IdentityVault SID and Node version checks in the policy phase before seed canaries. Outer JobRunner supervision remains unchanged. The native helper source and live provider seals remain unchanged.
- Include Windows-only preflight `Test-NativeProbe.ps1` with actual pinned Node success, nonzero status, output, stderr, missing path, and ambient NODE_OPTIONS isolation checks. Existing approval, workspace, ProgramData and local DPAPI checks remain. Linux Node tests do not execute the Windows-specific paths.

## Install and qualification
Use the reviewed companion command in elevated 64-bit Windows PowerShell 5.1. Two exact local approvals (`PROVISION JH075`, `QUALIFY JH075`) are mandatory. The command verifies previous deployment and runtime pins, creates protected staging, checks ZIP and source manifest, parses and runs the Windows unit scripts before account creation, then provisions three **new** nonadministrator local accounts and performs the nine synthetic probes. Existing accounts, failed evidence, passwords and Stage 1 are not modified. No retries after an incomplete qualification.

Default generated mode uses distinct locally generated passwords protected under provisioning-admin DPAPI; no password prompts. In explicit `-SharedLabPassword` mode, the supplied SecureString is copied for each of the three new accounts and stored as DPAPI-encrypted role-bound records. `logonMode` is part of the manifest-pinned layout and approval payload; shared mode may only report `SHARED_LAB_FIXTURE_PASS` / `LAB_QUALIFICATION_COMPLETE`. The result is a synthetic SID/ACL/DPAPI test, NOT independent authentication isolation. Shared account credentials are known to anyone with that password. Use only for temporary isolated development; never for production or real provider credentials. Accounts remain enabled until separately contained; do not expose them to network access. The shared-password companion contains the user-supplied test password as a literal and may be retained by PowerShell history/logging. It is outside the ZIP and not printed by the provisioner. The generated-password companion requires no password entry either and does not contain it.

Both PowerShell staging and pilot preparation and the JS qualification gate reject shared lab deployments. The live seal remains unconditional; no API key or provider credential is substituted or accepted by this mode. No exposed-secret scanner or global security policy is disabled. No live dispatch, paid calls, repository changes, Stage 1 task changes or JH-R019 advancement. Do not manually patch previous manifests or bypass no-replay guards.

## Expected results
`NATIVE_PROBE_UNIT_PASS`, `SHARED_LAB_LOGON_UNIT_PASS`, protected provisioning markers, then all nine controlled role probes. Shared lab terminal: `SHARED_LAB_FIXTURE_PASS`, `QUALIFICATION_SHA256`, `LAB_QUALIFICATION_COMPLETE`. Generated mode terminal: `CROSS_ACCOUNT_FIXTURE_PASS`, `QUALIFICATION_SHA256`, `QUALIFICATION_COMPLETE`. Only real Windows output can establish these results. Preserve failed evidence and stop on any error.

## Historical v0.7.4 runbook (not current instructions)

# v0.7.4 deployment runbook

# Jackhammer Commander Stage 2 v0.7.4 — no repeated Windows password entry

Baseline: verified v0.7.3 ZIP SHA-256 A305CB0B4545421BA8574DCBFADF604BCD06747D4CC428E138AD36AB515A878E.

## New setup
The recommended bootstrap is `Install-Qualify-JackhammerCommander-v0.7.4-command.txt` (separate companion). Paste the reviewed text into elevated 64-bit Windows PowerShell 5.1. It checks the existing v0.7.3 deployment manifest and exact Node/Copilot runtime hashes, copies the release and runtimes into protected staging, verifies source inventory and parses scripts, runs Windows-only offline tests, then calls `New-Deployment.ps1 -Qualify`. This is a new deployment with three new generated standard local accounts; the two earlier deployment trees, account SIDs, passwords, failure evidence and Stage 1 remain unchanged. No account is reset or automatically disabled. The old qualification failure is not replayed.

Two separate local approvals remain mandatory: PROVISION JH074 and QUALIFY JH074. There are no Windows password prompts in this fresh-deployment path. The three independent 68-character passwords are generated from 32 random bytes each and a fixed complexity prefix, kept in SecureString, encrypted with Windows PowerShell DPAPI CurrentUser, and stored only in admin-evidence/local-logon-ROLE.json with protected administrator/SYSTEM ACLs. These are Windows logon credentials, not provider credentials. Never upload those records or display their ciphertext. Same provisioning administrator and machine must be used for later automatic logon. No password is embedded in the package. The protected record is bound to deployment ID, role, account name, provisioning administrator SID and the account-created record checked against the manifest-bound SID. Local administrators/SYSTEM remain trusted, and DPAPI does not defend against a compromised provisioning administrator. Password expiration follows local account policy; no policy is changed. Preserve any incomplete provisioning and credentials; do not retry blindly.

## Corrected failure
The actual v0.7.3 log showed all three inline policy probes succeeded, then operator/seed failed Common.ps1 Assert-Root. The specific value returned by GetFolderPath in the child was not captured. The leading cause is per-process environment/known-folder resolution. v0.7.4 derives the root parent from the literal machine-wide 64-bit HKLM Explorer Shell Folders Common AppData value, validates it as a canonical fixed local NTFS path, and cross-checks it against the administrator known folder. The alternate-user process receives only an explicit allowlist, including verified ProgramData/ALLUSERSPROFILE/SystemDrive. No ambient secrets are forwarded. The policy phase now executes the actual pinned RoleProbe script through JobRunner and verifies root, manifest, role SID and effective RemoteSigned policy before seed or DPAPI operations. No persistent execution-policy or ACL weakening.

## Qualification
The existing nine probes execute in one guided command after the two approvals. Progress lines identify role and phase; the existing protected JSON diagnostics and no-replay guard remain. Successful result requires all three role reports, all eight verification checks per role, and exact deployment manifest binding. Expected terminal markers CROSS_ACCOUNT_FIXTURE_PASS and QUALIFICATION_COMPLETE. Do not continue on failure. Actual Windows account/DPAPI/filesystem behavior has not been executed by the build environment. Windows-only tests check machine root independence with environment variables removed and generated-secret DPAPI roundtrip; they run before account creation. The 125 Node tests include static source checks, not Windows execution.

The historical side-by-side v0.7.1 recovery path remains in source, with an explicit `-UseManualPasswords` option on Test-Deployment for legacy recovered accounts; it is not the recommended path and is not invoked by the companion command. Old manifests are not overwritten. The provider credential staging and pilot draft tools remain sealed or separately gated as before. No paid API, live provider process, repository mutation, Stage 1 task change, or JH-R019 advancement.

## Historical v0.7.3 reference (not the current install command)

# v0.7.3 secure deployment preparation — local operator runbook

## Scope and trust model

The release stays sealed: the preserved v0.6 JS `requireLiveRelease` and native `decrypt-live` paths reject before any provider access. The PS `Invoke-Broker.ps1` also rejects. A reviewable supervised broker-launch function is in `preflight.mjs`, behind that seal; its live branch has not been exercised. `Invoke-ControlledRole.ps1` launches only the controlled qualification probe, under the alternate account with a loaded user profile, a cleaned environment and the inherited JobRunner. No scheduling, service, firewall, account-policy or repository change is performed by the offline installer. Do not remove release seals.

Use an administrator-owned and trusted copy of the package for elevated operations; review the scripts before running. Verify the published ZIP SHA-256 and source-manifest SHA-256 out of band. The source manifest is an inventory, not an authenticated signature or a defense against a compromised bootstrap. The privileged provisioning administrator and SYSTEM are trusted. Three new standard local accounts are required for cross-account testing, including a nonadministrator operator. The existing user/account and Stage 1 key are intentionally not used. This is not isolation from administrators, kernel compromise, same-role hostile children, or all host credentials.

Prerequisites: Windows PowerShell 5.1 x64, .NET Framework 4.8 compiler, LocalAccounts module, fixed local NTFS, permission to create three local users with distinct passwords and log them on, and a trusted standalone `node.exe` v26.5.0 and actual `copilot.exe` 1.0.94-3. The latter version is historical diagnostic evidence only until the copied binary is independently qualified. Do not use a WinGet link, npm shell shim, symlink or unverified runtime. If host policy disallows alternate-user logon or ancestor ACLs fail, stop, do not change machine policy automatically. The kit does not download or execute Copilot during offline deployment; it copies and pins the exact supplied binary and does not claim the executable's dependencies or signature are trusted.

## 1. Offline installation (no elevated provisioning)

Run the standalone checksum-verifying installer from Downloads. It preserves previous installations and runs 121 Node tests and a pure PowerShell recovery-policy test plus baseline native synthetic IdentityVault/JobRunner qualification and the previous fixture scenarios. It does not create accounts, stage credentials, start a broker or create an approval. Record the exact installation path.

## 2. Review runtime pins (read only)

In a normal PowerShell 5.1 window, set `$release` to the exact path printed by the installer, then:

```powershell
$pins = & (Join-Path $release 'deployment\Get-RuntimePins.ps1')
$pins | Format-List
```

If the WinGet link cannot be resolved unambiguously, obtain the canonical executable path manually and pass `-CopilotExe` explicitly. Check publisher authenticity and dependency provenance independently. Hashes only identify the selected bytes. Do not replace a known working runtime by guesswork. Copy the paths and hashes to the administrator session, not credentials.

## 3. Provision accounts and directory layout (explicit local approval)

**Existing v0.7.1 failed deployment:** use the separately approved controlled recovery in `RECOVERY.md`, not fresh provisioning. The recovery path retains the existing identities and makes a fresh deployment tree.

In an elevated 64-bit Windows PowerShell 5.1 window, set `$release` to the reviewed source installation. Use the previously reviewed runtime paths and hashes and the published `source-manifest.json` SHA-256. Example, placeholders must be replaced:

```powershell
& (Join-Path $release 'deployment\New-Deployment.ps1') `
    -NodeExe '<canonical node.exe>' -NodeSha256 '<reviewed sha256>' `
    -CopilotExe '<canonical copilot.exe>' -CopilotSha256 '<reviewed sha256>' `
    -SourceManifestSha256 '<published source manifest sha256>'
```

The script validates input pins and source inventory before displaying the new random deployment ID and names. It displays the full SHA-256-bound approval payload and asks for the exact `PROVISION JH073 <24 lowercase hex>` phrase and then three masked new passwords; retain those passwords securely for later qualification. It never stores them or uses them as command arguments. No mutation occurs before approval. It creates a fresh `%ProgramData%\JackhammerCommanderStage2-Deployment-<id>` and three uniquely named nonadministrator users; only membership in built-in Users is added if needed. No existing account is reused or modified. Directory policy uses protected DACLs owned by Administrators with SYSTEM/Administrators trusted; role rights are explicit SID-based. It fails closed on unsafe ancestor permissions instead of changing existing host ACLs. It copies pinned source and runtime bytes, compiles the preserved helpers using the pinned system compiler, and makes an inventory manifest. The deployment manifest pin is printed; record it independently. Incomplete provisioning is quarantined; see RECOVERY.md.

Layout:

- `trusted/`: source and runtime files, readable/executable by the three role identities; writable only by trusted administrators and SYSTEM.
- `roles/<role>/home`: only that role and trusted administrators/SYSTEM. Provider `vault/` has the same private policy, distinct DPAPI CurrentUser ciphertext. Provider `mailbox/inbox` is operator-write/provider-read; `outbox` provider-write/operator-read. Other provider denied. Directory checks use protected DACLs; the operator is trusted for control-plane mutations.
- `config/`: operator-write, provider-read; exact run drafts only. `qualification/`: split canary/test evidence. `admin-evidence/`: trusted administrator/SYSTEM only. `manifest.json` and `layout.json`: role-read only. No live credentials exist after provisioning.

## 4. Cross-account qualification (explicit local approval)

Use the exact deployment root and separately recorded manifest SHA-256:

```powershell
& (Join-Path $release 'deployment\Test-Deployment.ps1') `
    -Root '<exact new root>' -ManifestHash '<printed manifest sha256>'
```

The script rechecks accounts, source/runtime manifest, protected DACLs, ancestor policy, recovery receipt/claim (if recovered), and exact prior qualification absence. It asks for `QUALIFY JH073 <24 lowercase hex>` and the three masked passwords. Nine controlled subprocesses run (policy preflight, seed and verify for each role). All three fixed policy preflights must pass before any seed. Each checks effective RemoteSigned, SID and nonadministrator status under the actual logon. The launcher uses process-scoped RemoteSigned, without overriding enforced Group Policy or unblocking remote-marked scripts. They use distinct real Windows logon tokens, verify native SID, require a nonadministrator token, and load user profiles for DPAPI. Each provider writes a unique synthetic canary using CurrentUser scope; the administrator copies ciphertext only into shared test files. All roles prove actual allowed/denied file opens (not just DACL comparisons), own/peer home and vault access, provider ciphertext decryption success only under its owner, and access denial when trying to decrypt a different account's shared ciphertext. They test trusted file write denial and split mailbox rights using separate sentinel files plus actual mailbox directory listing and exact DACL verification. The real mailbox stays empty. Node version is checked under each account. Copilot is not run, and no actual API token is needed. Each role report binds the exact run ID, SID and deployment manifest. Admin copies reports to protected evidence, records their hashes, and emits `CROSS_ACCOUNT_FIXTURE_PASS` only after all pass. No automatic retry; prior incomplete probe directories stop qualification.

The alternate-user launcher uses ProcessStartInfo with SecureString and LoadUserProfile, clean environment, fixed arguments, JobRunner and a 95s outer deadline for each 90s controlled probe. Output is collected asynchronously from these trusted fixed-output probes and size checked after collection, not a hard adversarial output memory cap. A timeout, abnormal status or uncertain output stops subsequent launches and preserves evidence. These are not provider sandbox or general Windows Job Object attack proofs. No v0.7.3 script was executed on Windows in the build environment; the complete policy/account/DACL/DPAPI runtime qualification is pending.

## 5. Optional sealed credential staging (not required for offline or draft qualification)

Only after cross-account qualification, and only with separate local approval, sign in to the appropriate new standard-user provider account. Use the protected deployment script, not the original user's installation. Example under the Commander account:

```powershell
& '<root>\trusted\app\deployment\Stage-Credential.ps1' `
    -Root '<root>' -ManifestHash '<printed manifest sha256>' -Role commander
```

Repeat separately under Copilot with `-Role copilot` if later authorized. It checks the role SID, manifest, qualification and vault ACL, requires `STAGE SEALED CREDENTIAL ...`, accepts only a masked existing dedicated credential, encrypts using DPAPI CurrentUser with the v0.6 live entropy, writes a new `key.dpapi` exclusively, verifies ciphertext readback and ACL, and clears plaintext buffers best effort. No live decryption or validation is performed; real credentials need not be staged until a future activation review. Never use Stage 1 credentials or paste a credential into chat, scripts, JSON or an environment variable. No overwrite, rotation, account password reset or actual provider account setup is attempted.

## 6. Prepare a run-specific draft (no authorization)

Copy `pilot-models.example.json` to an administrator-controlled new config file and fill in explicitly verified model names and current pricing. Values in the template are invalid placeholders intentionally. OpenAI tariff units are microdollars per million tokens ($1 = 1,000,000 microdollars). Copilot credits and reservations are admission estimates, not hard provider billing controls. No pricing/model entitlement lookup is done by this kit. The exact pilot limits are two iterations, 600000 ms, and 100 cents combined proposed budget; the historical general limits remain five, 7200000 ms, 1000 cents. The sum `(2*openaiReserveMicro + copilotCredits*10000)*2` must fit $1. Run as elevated provisioning administrator:

```powershell
& (Join-Path $release 'deployment\Prepare-Pilot.ps1') `
    -Root '<exact root>' -ManifestHash '<printed manifest sha256>' `
    -ConfigFile '<new reviewed model/tariff JSON>'
```

Rechecks manifest, runtime, accounts, ACLs, role-report evidence and fresh provider homes/mailboxes. Generates exclusive bindings, 15-minute plan and draft receipt that binds manifest hash, qualification digest, plan digest, context and identities. Outputs `DRAFT_NOT_AUTHORIZED`, no approval object. A future activation release must authenticate the operator and explicitly bind the receipt, manifest and plan to a new approval; the preserved v0.6 phrase alone only binds the plan, not the full deployment manifest. Do not attempt live launch in this release. Multiple draft IDs are not multiple authorized runs; never reuse a deployed mailbox after dispatch or ambiguity. Real API and Copilot compatibility, restricted egress, dependency trust, role process isolation, and soft-limit risk acceptance remain outstanding.
