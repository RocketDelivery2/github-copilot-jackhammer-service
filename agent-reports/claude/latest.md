<!-- Sanitized status report published by Claude (independent reviewer). Original task: JH-R017-CLAUDE-SECURITY-ACCEPTANCE (2026-12-04, backfilled at 20261204T062602Z). Reviewed refs: main cb97f9330c4a370630460a6191822fdadb14bc58, PR #296 2f1b4ba3070306f661c0b1aea9acd0f8f2591c37, PR #294 c5b8dfba9edf99b374789c594959992d0090bbbf. Superseded by later reports in history/. -->

# JH-R017 — Claude security acceptance and QA release gates

- **Task:** JH-R017-CLAUDE-SECURITY-ACCEPTANCE (finishes JH-R016-CLAUDE-SECURITY-RELEASE)
- **Agent / role:** Claude (Opus 5.5), principal security architect, independent reviewer
- **Mode:** read-only. No code edits, settings changes, comments, approvals, merges, credentials, provider calls or deployment. GitHub data came from the authenticated read API, the **unauthenticated** public Actions API, and two public run pages plus one GitHub Docs page read in a browser without signing in.
- **Date:** 2026-12-04 (UTC)
- **Supersedes:** nothing. It extends R012 and R016, whose findings stand unless corrected here.

**Tested vs assured.** Each finding below carries a tag:
- **[TESTED]** I ran it or read it live in this session.
- **[SOURCE]** I read it in the exact source or GitHub configuration, but did not execute it.
- **[DERIVED]** It is reasoning from the tested or source findings.
- **[ASSURANCE]** It is a security property claimed under stated assumptions. It is not a test result.

---

## 0. Bottom line

1. **SHA-1: choose Option C+D.** Merge PR #296 as the confidentiality fix once it has a **fail-closed SHA-1 self-qualification gate**. That gate is a bounded, explicitly weaker assurance contract. Separately, require **external Git binary provenance** before production activation (Q3 operator-recorded, Q4 automated). Option A at merge time is not proportionate. Option B disables every GitHub-hosted repository. OD-4 is **preserved, not weakened** (§1.4).
2. **PR #296 at `2f1b4ba` must not merge.** It has no SHA-1 gate. The required change is small and was already approved.
3. **The issue #94 controls audit is blind.** Its workflow token cannot read branch protection. The script treats GitHub's error body as data, so it reports **all six** checks as FAIL whatever the real settings are. Two of its six claims are false today (deletions are blocked; "up to date" is on). The other four are true. **[TESTED]**
4. **The `startup_failure` runs are GitHub's new default `pull_request_target` block for public repositories, enforced since 2026-12-02.** The cause is not a repository bug. The effect is that `safe-automerge`, `dependabot-auto-merge` and `dependabot-auto-approve` **no longer run at all**. That makes merges safer. It does not affect QA. **[TESTED]** I recommend **not** re-allowing that trigger.
5. **Merge sequence from R016 still holds** (refs unchanged): review #294 at `c5b8dfb`, merge it, add the gate to #296, re-review, then merge #296. JH-SAFE-001 and #297 stay separate and later.

---

## 1. Verified refs (refreshed 2026-12-04 ~05:20Z) [TESTED]

| Ref | Live value | Same as R016 |
|---|---|---|
| `main` | `cb97f9330c4a370630460a6191822fdadb14bc58` (last commit 2026-11-19) | yes |
| PR #296 | head `2f1b4ba3070306f661c0b1aea9acd0f8f2591c37`, base `cb97f93`, draft, unmerged, `clean` | yes |
| PR #294 | head `c5b8dfba9edf99b374789c594959992d0090bbbf`, base `cb97f93`, draft, unmerged, `clean` | yes |
| Repository | public, owner type **User** (personal account), `allow_auto_merge: true`, `delete_branch_on_merge: true` | yes |

Because the refs are unchanged, R016's validation still applies with no re-run needed:
- #294: 528/528 tests pass.
- #296: 581 pass, 3 skipped.
- Combined merge tree `1657fbeb…`: 583 pass, 3 skipped, 0 fail.
- All three pass with no network, and build and lint exit 0.

---

## 2. Part 1 — SHA-1 trust adjudication

### 2.1 "Prior PASS vs Codex" is not a contradiction
- **R009 Addendum 2** gave PASS at `2f1b4ba` on the **four R008 gates and OD-3 only**. It listed "SHA-1 collision resistance is not qualified" as unresolved risk 1, needing a human decision. **[SOURCE]**
- **R012** then returned **CHANGES_REQUIRED** at the same head, for exactly that gap. **[SOURCE]**
- So Claude and Codex agree that `2f1b4ba` should not merge. The only disagreement is about **what remedy is required for merge**.

### 2.2 Options compared

| | **A. Attested SHA1DC Git builds** | **B. SHA-256-only production snapshots** | **C. SHA-1 under a bounded weaker assurance contract** (self-report gate) | **D. Separate the confidentiality fix from a stricter provenance gate** |
|---|---|---|---|---|
| **What it is** | Before any SHA-1 read, verify a signed or independently verified Git package or build (Authenticode signer allowlist on Windows; signed package metadata plus `dpkg --verify` / `rpm -V` on Linux), bound to the launcher and the real binary | Refuse SHA-1 object-format repositories | Require Git ≥ 2.50 whose `git version --build-options` prints exactly `SHA-1: SHA1_DC`, from the same resolved `GIT_EXECUTABLE_PATH`, before any `cat-file`, provider call or GitHub mutation. Fail closed. No bypass | Merge #296 as the egress and privacy fix. Put binary provenance (A-class controls) on the production-activation path |
| **Attacker it stops** | Honest misconfiguration, plus binary substitution by a non-root user or a supply-chain swap of the package, provided signature roots are intact | Every SHA-1 collision attacker, because there is no SHA-1 at all | Honest or misconfigured builds (OpenSSL, BLK or Apple backends; Git < 2.50) | Does not stop an attacker by itself. It places controls at the right gate |
| **Attacker it does not stop** | A root or host compromise; a malicious vendor; unknown collision classes | — | A hostile or patched binary that lies in its self-report. Such a binary already controls every object byte, so DC adds nothing against it **[DERIVED]** | — |
| **Actual guarantee** **[ASSURANCE]** | The binary is the vendor's build, so the vendor's DC configuration applies. Detection of **known** collision classes. **Not** collision resistance | Real collision resistance (SHA-256) | The trusted, operator-chosen binary **reports** a DC backend, and every verified object goes through that binary's `hash-object`, where a DC hit fails closed. Detection of **known** classes only. **Not** collision resistance, **not** binary authentication | Confidentiality improves now. Provenance assurance is gated before trust is extended |
| **Compatibility loss** | Each platform needs a qualified artifact and trust root, and none exists yet (Copilot, REPORTED). SHA-1 is unusable until that is built | **All GitHub-hosted repositories, including Jackhammer's own.** GitHub does not host SHA-256 repositories (secondary sources; UNKNOWN per R012) | Git < 2.50 is refused for SHA-1 (stock Ubuntu 24.04 Git 2.43 is refused **[TESTED R012]**). Self-analysis is preserved on Git ≥ 2.50 DC builds | None |
| **Operational burden** | High: per-OS verifier code, a trust-root list, update churn, and Windows launcher-to-real-binary binding | Low code cost, but the product is unusable | Low: one parser function, one call site, tests and docs | Low: a written gate definition (this report) |
| **Negative tests that prove it** | Unsigned or wrong-signer binary refused; signer is right but the binary hash is not in the signed manifest; launcher signed but target unsigned; revoked or expired cert; offline verification failure, each with zero `cat-file`, provider or GitHub calls | A SHA-1 repository is refused before any object read; a SHA-256 repository passes | R012 §10 items 1–11: missing `SHA-1:` line; OpenSSL, BLK and Apple backends; spoof formats (suffix, leading space, case, Unicode, duplicates, `non-collision-detecting-SHA-1:` only); CRLF accepted but trailing space rejected; non-zero exit, timeout or oversize; Git 2.49; bypass env and config ignored; argv[0] binding; a real DC Git positive that **fails, not skips** | Gate matrix §4 is enforced by the checklist, and QA results carry a gate label |
| **Assessment** | Proportionate for **Q4**. Not proportionate for the #296 merge | **Rejected:** it disables the product | **Chosen** for merge | **Chosen** for gate placement |

### 2.3 SHA1DC_FINAL_VERDICT
**Adopt C + D.**
- **For the PR #296 merge:** Option C, implemented exactly as R012 §6, with the R012 §10 tests and honest docs.
- **Before production activation:** Option A-class external binary provenance. At **Q3** it is operator-recorded. At **Q4** it is automated and covers the whole Git TCB, including the launcher and the real binary.
- **Option B is rejected.**
- **Option A as a merge blocker is rejected.** Against the only adversary it adds protection for (a substituted binary), a DC-only attestation is incoherent unless it authenticates the whole binary that is already trusted for every object read. That whole-binary authentication is exactly the production gate.

**Acceptance conditions for C at merge:**
1. The gate runs after `--show-object-format=storage` returns `sha1` and **before** any `cat-file`, provider call or GitHub mutation, on the **same** resolved executable, with the same sanitized environment, config, timeout and byte cap.
2. Accept only exactly one `SHA-1: SHA1_DC` line, stripping at most one trailing CR. Reject everything else listed in R012 §6.2.
3. Use a stable `OutboundContentError` message. No environment variable, config key or option may skip the gate.
4. The SHA-256 path is unchanged.
5. All R012 §10 tests pass. Linux and Windows CI show the real SHA-1 self-repository snapshot **passing on a DC Git ≥ 2.50**. If the runner's Git is older, CI must go red and Git must be pinned. It must not skip.
6. `.env.example` and error text say "self-reported compile-time backend of a trusted binary; detects known collision-attack classes; not collision resistance; not an attestation against a hostile binary."
7. A fresh exact-head review of the new head (Claude, with Codex optional) and the combined-tree check from §6.

### 2.4 OD-4 is preserved, not weakened
- OD-4 requires verification of the full commit → root tree → recursive trees → path, mode, type and ID → blob-byte chain with the detected object format. R009 found #296 meets that at `2f1b4ba`. **[SOURCE]**
- OD-4 also requires that the PR "Specify and test SHA-1 collision-detection limitations; do not silently assume Node SHA-1 rehash is Git SHA1DC". Option C is exactly that specification plus its tests.
- What C does **not** provide is the R011 literal "operator-controlled, independently verified trust source". Christopher scoped that to the production gate on the R012 decision card ("Self-report gate now, signing later"). This report keeps that scoping and **moves the requirement; it does not delete it**: the requirement is Q3 and Q4 acceptance item P-1 (§4).

---

## 3. Part 2 — Branch protection and workflows

### 3.1 Issue #94 [TESTED]
- Issue #94 is open, labelled `controls-audit`, created 2026-08-02, with 78 comments (75 from the bot). The newest is 2026-12-04T04:21Z.
- Every bot report since September lists the **same six FAILs**.

**Root cause: the audit cannot read what it audits.**
- `controls-audit.yml` runs `gh api repos/$REPO/branches/main/protection 2>/dev/null || true` using `GITHUB_TOKEN`, with permissions `contents: read, issues: write`. **[SOURCE]**
- Reading branch protection needs repository **administration** read access, which `GITHUB_TOKEN` cannot be granted (GitHub's documented permission model; **[DERIVED]** for this run, because the Actions log needs sign-in).
- `gh api` writes the JSON error body to **stdout** on failure. **[TESTED]**: a 404 path returned `{"message":"Not Found",…}` on stdout.
- So `BP_JSON` is non-empty, the script's "unable to read" branch never fires, and every `jq` check evaluates to false.
- **Proof that it is blind:** the audit says "branch deletions allowed" and "up to date disabled". The live API (admin-scoped read in this session) shows `allow_deletions.enabled: false` and `required_status_checks.strict: true`. **[TESTED]** Only an unreadable response explains reporting both as FAIL.

| Audit claim | Live truth [TESTED] | Real issue? | Class |
|---|---|---|---|
| ≥1 approving review not enforced | `required_approving_review_count: 0` | **Yes** | Repository setting |
| Up-to-date branches disabled | `strict: true`, but there are no required contexts, so it is ineffective in practice | Partly. It works once checks are required | Repository setting + audit false positive |
| Missing required `test-and-build` | `contexts: []`, `checks: []` | **Yes** | Repository setting |
| Missing required `CodeQL` | Not required | **Yes** | Repository setting |
| Force pushes allowed | `allow_force_pushes.enabled: true` | **Yes** | Repository setting |
| Deletions allowed | `allow_deletions.enabled: false` | **No, false positive** | Workflow misconfiguration (audit) |
| (implicit) audit can read protection | It cannot | **Yes** | **Missing access rights** + workflow misconfiguration (error not detected) |

- **GitHub plan limitations:** none found. Branch protection and rulesets, including required reviews, required checks, force-push and deletion blocks, are available for **public** repositories on the Free plan. **[DERIVED** from GitHub's plan docs; not re-fetched**]**
- On a **personal-account** repository, "restrict who can push" is not available. Nothing in the checklist needs it.
- **Other settings:** `enforce_admins: false`, `required_signatures: false`, `required_linear_history: false`, `required_conversation_resolution: false`, no rulesets. **[TESTED]**

### 3.2 `startup_failure` runs [TESTED]
- **33 runs**, all `pull_request_target`: 11 each for `safe-automerge`, `dependabot-auto-merge` and `dependabot-auto-approve`. All were on PR #296 and #294 pushes from **2026-12-03 onward**.
- The last successful `safe-automerge` run was 2026-11-28T08:40Z.
- Neither `main` (2026-11-19) nor these workflow files (2026-08-01) changed in between.
- The annotation on both run pages I opened (safe-automerge #158 and dependabot-auto-merge #206) reads: "GitHub restricts `pull_request_target` on public repositories by default. To allow the event trigger, configure an Actions policy."
- GitHub Docs ("Securely using pull_request_target", read live) say that for public repositories without an Actions event policy, a default policy blocks `pull_request_target`, and that GitHub would **enforce it on 2026-12-02**. That date matches the first failure.

| Affected workflow | Effect now | Class | Impact on QA | Impact on merge security |
|---|---|---|---|---|
| `safe-automerge.yml` | Never runs. Cannot arm `gh pr merge --auto` | GitHub platform policy (not plan, not access) | **None** | **Positive:** removes a path where an `automation` **label** satisfied the actor gate and `--auto` merged immediately because zero checks and reviews were required (R016 §3) |
| `dependabot-auto-merge.yml` | Never runs. Dependabot PRs are no longer auto-merged | Same | None | **Positive:** dependency updates could previously auto-merge without required tests |
| `dependabot-auto-approve.yml` | Never runs | Same | None | Positive |
| `auto-merge.yml` (`pull_request` trigger) | **Still runs.** `approve-and-merge` reported success at `2f1b4ba` and `c5b8dfb`. R016 found its approve and merge steps skipped at `2f1b4ba` because the gates failed (draft) | Workflow design | None | **Still a live auto-approve and auto-merge path.** Gate logic is the only control while branch protection enforces nothing |
| `controls-audit.yml` | Runs daily and appends a false-but-alarming report to #94 | Workflow misconfiguration + missing access rights | None | **Negative:** the drift signal is useless, so real drift is invisible |
| Review bots (architecture, engineering-quality) | Post long comments on PRs | Noise | None | None |

**Recommendation:** leave the default `pull_request_target` block in place. Do **not** create an allow policy. If Dependabot auto-merge is wanted later, rebuild it on `pull_request` after branch protection requires checks. The broken audit should be fixed or retired: fixing it needs a token with administration read, so a fine-grained PAT stored as a secret is an operator credential decision. Until then, record branch-protection state manually at each gate.

### 3.3 Operator-executable branch-protection checklist (do not run until Christopher decides)

Location: **Settings → Branches → Branch protection rules → `main` → Edit**. A ruleset can do the same under **Settings → Rules → Rulesets**.

1. ☐ **Require a pull request before merging** → on.
2. ☐ **Required approvals: 1.** Sole-maintainer caveat: GitHub does not let you approve your own PR. Either leave **"Do not allow bypassing the above settings"** off, so you can merge your own PRs with the admin bypass (which is recorded), or add a second reviewer account. Copilot- and Codex-authored PRs can be approved by you normally. **Human decision H-4.**
3. ☐ **Dismiss stale pull request approvals when new commits are pushed** → on. This enforces the exact-head rule.
4. ☐ **Require approval of the most recent reviewable push** → on.
5. ☐ **Require status checks to pass** → on. ☐ **Require branches to be up to date** → on (already `strict`).
6. ☐ Add required checks, typed exactly as they appear on PR heads **[TESTED names]**:
   - `test-and-build` (app: GitHub Actions)
   - `CodeQL` (app: GitHub Advanced Security)
   - **After PR #296 merges:** `windows-repository-tests`. Do **not** add it earlier: PR #294's branch has no such job, so #294 would wait forever.
7. ☐ **Require conversation resolution before merging** → on (optional; recommended).
8. ☐ **Allow force pushes** → **off**.
9. ☐ **Allow deletions** → off (already off; confirm).
10. ☐ **Do not allow bypassing the above settings** (enforce admins) → your choice per item 2. Turn it on at **Q4**, with a second reviewer identity.
11. ☐ **Settings → General → Pull Requests → Allow auto-merge** → **off** until Q4 is separately approved. This neutralizes `auto-merge.yml`'s `--auto` path even if its gates misfire.
12. ☐ **Settings → Actions → General → Workflow permissions** → "Read repository contents and packages permissions" and **uncheck "Allow GitHub Actions to create and approve pull requests"**. Workflows that declare explicit write permissions still get them. This blocks `GITHUB_TOKEN` approvals, which removes the `auto-merge.yml` and Dependabot approve paths.
13. ☐ Leave the default **`pull_request_target` block** in place (no allow policy).
14. ☐ After the changes, record a screenshot or `gh api repos/…/branches/main/protection` output into the gate evidence. The automated audit cannot confirm it (§3.1).

These are repository-settings changes. The project rules say agents may not make them. Each item is reversible.

---

## 4. Part 3 — Release gates: acceptance criteria

The criteria are checkable. "Evidence" names what must be recorded. Labels: **E-n** egress, **D-n** DRY_RUN, **T-n** task admission, **S-n** source identity, **M-n** mutation control, **P-n** provenance.

### Q1 — Offline deterministic QA (start now; no live credentials)

| # | Criterion | Evidence |
|---|---|---|
| Q1-1 | Runs on a pinned commit or tree (PR heads or the combined tree `1657fbeb…`). Results carry the label "Q1 offline – not production qualification" | head, tree and `git status` clean |
| Q1-2 | **No network:** network namespace or firewall denies egress (for example `unshare -rn`) | command line + exit code |
| Q1-3 | **No credentials:** env cleared (`env -i`). No `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or `GITHUB_TOKEN`; a dummy value only where the config schema demands one | env dump with values redacted |
| Q1-4 | Isolated Git config: empty `HOME`, `GIT_CONFIG_NOSYSTEM=1`, absolute `GIT_EXECUTABLE_PATH` | env |
| Q1-5 | `npm ci --ignore-scripts`, then lint, build and `npm test` all exit 0. Skips must be listed, and no SHA-1-gate test may be skipped | counts per suite |
| Q1-6 | Providers are **fake and injected** (`createTasks` `ResponsesClient`; Knights `registry`). No module-level real client is reached (with Q1-2, a network call would fail the test) | test list |
| Q1-7 | Fixtures: SHA-256 repositories (object chain, bounds, selection, egress), **plus** fake-Git SHA-1 negative tests (R012 §10) once the gate exists, plus one real DC Git ≥ 2.50 SHA-1 positive test where available | test names |
| Q1-8 | Negative security tests present and passing: secret path exclusions, oversize, FIFO, junction or symlink, replace refs, damaged objects, zero provider calls on rejection, DRY_RUN linked-PR zero-mutation (#294) | test names |
| Q1-9 | Determinism: two consecutive runs give identical pass, fail and skip counts and identical snapshot manifests for the same fixture | diff of outputs |

**Status:** met today for #294, #296 and the combined tree on Q1-1 to Q1-6, Q1-8 and Q1-9 counts. **[TESTED in R016]** Q1-7 SHA-1 gate tests do not exist yet. Q1 needs no merge.

### Q2 — Isolated staging QA (no production GitHub mutations)

| # | Criterion | Why |
|---|---|---|
| Q2-1 | **E-1:** never run `main` at `cb97f93` with a real provider key. **[SOURCE]** On `main`, `runOnce` zips the working tree (excludes only `.git`, `node_modules`, `dist`, `build`, `.env*`, so `.npmrc`, keys and `credentials.json` would be included) and uploads it to OpenAI Files (`purpose: 'assistants'`) **regardless of DRY_RUN**. Q2 runs only a ref containing #296 (OD-3 ZIP removal) | Raw ZIP exposure on `main` |
| Q2-2 | **E-2:** if any real repository content reaches a live provider, the SHA-1 gate (C) must be present, or only SHA-256 fixtures are used | §2 |
| Q2-3 | **M-1, primary control:** the only GitHub token present is a fine-grained token scoped to **one throwaway sandbox repository**. No token can write to `RocketDelivery2/github-copilot-jackhammer-service` or any production repository | Credential isolation outranks flags |
| Q2-4 | **M-2:** the sandbox repository contains no `auto-merge`, `safe-automerge` or Dependabot workflows, or Actions is disabled there | No workflow-driven merges |
| Q2-5 | **D-1:** `DRY_RUN` must be set to the literal `true`, and the run log must show `Dry run: true` at startup before any GitHub call. **[TESTED]** today `""`, `flase`, `on`, `TRUE ` and `false` all parse to `false`. Until JH-SAFE-001 lands, the start script must refuse anything except `DRY_RUN=true` | Malformed DRY_RUN fails open |
| Q2-6 | **D-2:** expect, and accept only in the sandbox, that `ensureLabels()` creates labels even in DRY_RUN **[SOURCE]**. Any other write observed in the sandbox audit log during a DRY_RUN pass fails Q2 | Known unguarded mutation |
| Q2-7 | **T-1:** no model-generated issue is assigned to Copilot or any agent. `AUTO_ASSIGN_COPILOT` and autopilot flags are off. Issue #297 admission is not yet implemented, so all model output stays in the sandbox and is reviewed by a human | Task admission gap |
| Q2-8 | **S-1:** every run records the snapshot `commitSha`, object format, Git path, `--build-options` output and coverage counts. The snapshot is `rev-parse HEAD`, not an externally expected SHA (R009 risk 6), so the operator confirms the expected SHA manually | Source identity |
| Q2-9 | Provider budget cap and per-run token limit set. A kill switch (stop the process) is documented | Cost / runaway |
| Q2-10 | The sandbox repository's audit log (Settings → Audit log, or the events API) is exported after each run and diffed against the expected writes | Detect unauthorized mutations |

### Q3 — Authorized live provider and GitHub integration (human merges)

All of Q2-1, Q2-2 and Q2-8 to Q2-10, plus:

| # | Criterion |
|---|---|
| Q3-1 | `main` contains **#296 with the SHA-1 gate** (fresh exact-head review PASS) and **#294** (fresh exact-head review PASS) |
| Q3-2 | **JH-SAFE-001** merged and reviewed: strict booleans where an unrecognized value is a startup error; `ensureLabels` guarded by DRY_RUN; merges pinned with `sha`; draft, fork, unknown-mergeability and base-mismatch refusal; verified merge response; branch-owner check before delete |
| Q3-3 | **Issue #297** admission merged and reviewed: no model-originated issue write or assignment without operator approval (R005 A1–A12) |
| Q3-4 | Branch-protection checklist items 1–9 and 11–13 applied, with evidence recorded manually (§3.3 item 14) |
| Q3-5 | **P-1 (operator-recorded provenance):** for the configured `GIT_EXECUTABLE_PATH`, record the Windows Authenticode signer (Git for Windows), covering both `cmd\git.exe` and `mingw64\bin\git.exe` if the launcher is used, or the Linux package name, version and `dpkg --verify` / `rpm -V` result, plus the binary's SHA-256 |
| Q3-6 | Automation flags `FULL_AUTOPILOT`, `AUTO_APPROVE_PR` and `AUTO_MERGE_PR` are **false**. All merges are done by a human |
| Q3-7 | Token scope: a fine-grained token limited to the target repository with the minimum permissions (issues, pull-requests read/write; contents read). No admin |

### Q4 — Unattended automation (not approved; separate future decision)

All of Q3, plus:

| # | Criterion |
|---|---|
| Q4-1 | **Exact-head PR authorization:** each merge request carries an expected head SHA, and GitHub's merge is called with `sha=<expected>`. Any head change since the last review or check evaluation means refuse |
| Q4-2 | **Verified merge outcome:** after merging, re-read the PR and `main`, confirm `merged: true`, `merge_commit_sha` present, `main` contains it, and the merged tree equals the evaluated tree. Otherwise quarantine |
| Q4-3 | Independent reviewer identity: Jackhammer's token cannot satisfy the required review. Enforce admins on (checklist item 10) |
| Q4-4 | **P-2:** automated external Git TCB provenance (Option A-class), enforced before any SHA-1 or SHA-256 read |
| Q4-5 | Plane 2: snapshot commit bound to an externally expected SHA from the authenticated GitHub API |
| Q4-6 | WAL and idempotency, retry, circuit breaker and quarantine, self-modification approval (Jackhammer changing its own repository), task-type allowlists, VERIFIED-evidence authority. Each is merged as its own reviewed workstream |
| Q4-7 | Repository auto-merge re-enabled only after Q4-1 to Q4-6, by explicit operator decision |

---

## 5. Merge sequence (Part 4)

Confirmed against the refreshed refs (unchanged). The overlap is `src/index.ts` only. It merges cleanly both ways, and the combined tree is green. **[TESTED R016]**

1. **H-1** Christopher confirms C+D (§2.3).
2. Fresh exact-head review of **#294 @ `c5b8dfb`**. It is unreviewed because R003 covered `d54e8cf`.
3. **H-2** Christopher merges #294 (merge commit or squash). No rebase.
4. Copilot adds the gate, its tests and docs to #296 as **new commits on `2f1b4ba`**. No rebase.
5. Fresh exact-head review of the new #296 head, plus a **combined-tree check**: `git merge-tree --write-tree <main after #294> <new #296 head>`, then lint, build and tests on that tree. Record the tree hash.
6. **H-3** Christopher merges #296. If "Update branch" is required (it will be once checks are required with `strict`), the reviewer confirms that the update commit's tree equals the step-5 tree. That is a mechanical check, not a re-review.
7. **H-4** Christopher applies the branch-protection checklist, adding `windows-repository-tests` only after step 6.
8. **JH-SAFE-001**: its own branch from post-#296 `main`, its own PR, its own review. Not bundled with #294 or #296.
9. **Issue #297**: its own PR after JH-SAFE-001 (shared config parser and write port per R005 O3). Not bundled.

---

## 6. Structured return

```
SHA1DC_FINAL_VERDICT:
  Adopt C+D. Merge-time: fail-closed self-report gate (Git >= 2.50, exact "SHA-1: SHA1_DC" from the
  same resolved binary, before any object read/provider/GitHub call, no bypass; SHA-256 unchanged).
  Production: external Git binary provenance (Q3 operator-recorded, Q4 automated, whole TCB).
  B rejected (disables all GitHub-hosted repos). A rejected as a merge blocker (incoherent unless it
  authenticates the whole binary, which is the production gate). SHA1DC = detection of known attack
  classes, never collision resistance. OD-4 preserved; R011's independent-trust-source requirement moved
  to Q3/Q4, not removed.

PR296_MERGE_RECOMMENDATION:
  DO NOT MERGE 2f1b4ba. Mergeable after R012 §6 gate + §10 tests + honest docs as new commits (no rebase),
  fresh exact-head review PASS, and combined-tree validation against post-#294 main. No signing needed.

BRANCH_PROTECTION_FINDINGS:
  Real (repository settings): 0 required reviews; no required checks (so strict=true is ineffective);
  force-push allowed; enforce_admins off; repo allow_auto_merge on.
  False positives: "deletions allowed" and "up to date disabled" are wrong today.
  Root cause of #94: controls-audit uses GITHUB_TOKEN (no administration read) and treats gh's
  stdout error JSON as protection data, so it reports all six checks FAIL whatever the settings are
  (missing access rights + workflow misconfiguration). No plan limitation found.

WORKFLOW_STARTUP_FAILURE_FINDINGS:
  33 startup_failure runs (safe-automerge, dependabot-auto-merge, dependabot-auto-approve; 11 each)
  since 2026-12-03 = GitHub default pull_request_target block for public repos, enforced 2026-12-02
  (run annotations + GitHub Docs). Not a repo bug. QA impact: none. Merge security: positive (removes
  label-gated --auto merge paths). Recommend keeping the block. auto-merge.yml (pull_request) still
  runs and remains a live approve/merge path. controls-audit is noise until fixed. Review bots = noise.

Q1_ACCEPTANCE: §4 Q1-1..Q1-9. No credentials, no network, fake providers, pinned head, isolated Git
  config, SHA-256 fixtures + fake-Git SHA-1 negatives. Met today except the SHA-1 gate tests
  (the gate doesn't exist yet). No merge required.

Q2_ACCEPTANCE: §4 Q2-1..Q2-10. Never run main's ZIP upload path with a real key; sandbox-scoped token
  only; DRY_RUN must be the literal "true" (current parser fails open); ensureLabels write accepted
  only in sandbox; no agent assignment (no #297 yet); record commit/format/Git build/coverage; audit-log diff.

Q3_ACCEPTANCE: §4 Q3-1..Q3-7. #296(gate)+#294 merged, JH-SAFE-001 and #297 merged, branch
  protection applied, operator-recorded Git provenance, autopilot flags false, least-privilege token.

Q4_ACCEPTANCE: §4 Q4-1..Q4-7. sha-pinned merges, verified merge outcome with tree equality,
  independent reviewer, automated Git TCB provenance, Plane 2 expected-SHA binding, WAL/retry/
  quarantine/self-modification/allowlist/evidence workstreams. NOT APPROVED.

MERGE_SEQUENCE: §5. Review #294@c5b8dfb -> merge #294 -> gate commits on #296 -> review + combined-tree
  check -> merge #296 (tree-equality if updated) -> branch protection (+windows check) ->
  JH-SAFE-001 (separate PR) -> #297 (separate PR).

HUMAN_DECISIONS:
  H-1 confirm C+D; H-2 merge #294 after review; H-3 merge #296 after gate + review;
  H-4 apply the §3.3 checklist, including the sole-maintainer approval/bypass choice;
  H-5 keep the pull_request_target block (recommended) and turn off repo auto-merge;
  H-6 fix controls-audit with an admin-read secret token, or retire it;
  H-7 create the Q2 sandbox repo and scoped token.

BLOCKING_SECURITY_ITEMS:
  B1 SHA-1 gate missing in #296 (merge blocker).
  B2 #294 head unreviewed (merge blocker).
  B3 main uploads a raw working-tree ZIP to OpenAI regardless of DRY_RUN (blocks any live-key run of main; fixed by #296).
  B4 DRY_RUN fails open on malformed input + ensureLabels writes in DRY_RUN (Q3 blocker; JH-SAFE-001).
  B5 no task admission (Q3 blocker; #297).
  B6 branch protection enforces nothing; repo auto-merge on; auto-merge.yml live (Q3 blocker; operator).
  B7 no external Git provenance (Q3 operator-recorded / Q4 automated).

NONBLOCKING_ITEMS:
  controls-audit false positives; review-bot comment noise; #294 DRY_RUN log says "continuation posted"
  when nothing was posted; snapshot omits core files and README (R009 risks 2-3); Windows cmd\git.exe
  launcher not covered in CI; optional core.sha1dcBackend=c pin; command-runner bare names (separate
  workstream); GitHub SHA-256 hosting status UNKNOWN.

NEXT_COMMANDER_ACTION:
  Send Claude (Codex optional) a fresh exact-head review of PR #294 at c5b8dfba, and in parallel
  authorize Copilot to implement the R012 §6/§10 SHA-1 gate on the existing PR #296 branch (new commits, no rebase).
```

---

## 7. Evidence classification

**VERIFIED / [TESTED]**
- Refs; repository and branch-protection settings.
- Issue #94 content and report history.
- `gh api` writes error JSON to stdout.
- 33 `startup_failure` runs, their workflows, dates and annotation text.
- Last successful `safe-automerge` run time; workflow and `main` last-change dates.
- GitHub Docs default-policy text and the 2026-12-02 enforcement date.
- Check-run names on PR heads.
- DRY_RUN parser probe and the R016 test, build and lint results.

**[SOURCE]**
- `controls-audit.yml` logic.
- `main` ZIP upload path (`src/index.ts`, `src/repo.ts:62-75`, `src/openai.ts:55-58`).
- `ensureLabels` unguarded.
- R009 and R012 text; OD-4 text.

**DERIVED**
- The audit's blindness mechanism (GITHUB_TOKEN lacks administration).
- Security effect of the `pull_request_target` block.
- A-vs-C coherence argument.
- Sole-maintainer approval constraint.
- No plan limitation.

**ASSURANCE (not tests)**
- What Option C guarantees (§2.2): self-reported backend detection of known collision classes under a trusted binary.
- What Option A would guarantee.

**ASSUMPTION**
- Codex's text matches the Commander and user summaries (it is not on GitHub).

**UNKNOWN**
- CI runner Git versions.
- Actions log contents (they need sign-in).
- Whether an Actions event policy is configured anywhere (the settings API is blocked by this session's proxy).
- GitHub SHA-256 hosting status.

**NOT PERFORMED**
- Any settings change, comment, review, approval, merge, push or provider call.
- A full review of #294 at `c5b8dfb`.
- Reading Actions logs (sign-in required).
- A Windows probe.

## Sources
- [GitHub Docs: Securely using pull_request_target, "Default policy for pull_request_target"](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target)
- Run annotations: [safe-automerge #158](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/actions/runs/47270093608), [dependabot-auto-merge #206](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/actions/runs/47270094848)
- [Issue #94](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/issues/94)
- [SHA-1 collision detection on GitHub.com (2017)](https://github.blog/2017-03-20-sha-1-collision-detection-on-github-com/)
- JH-R012, JH-R016, and JH-R009 in `reviews/`
