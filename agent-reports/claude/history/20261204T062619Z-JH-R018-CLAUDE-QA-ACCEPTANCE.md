<!-- Sanitized status report published by Claude (independent reviewer). Task: JH-R018-CLAUDE-QA-ACCEPTANCE, published 20261204T062619Z. Reviewed refs: main cb97f9330c4a370630460a6191822fdadb14bc58, PR #310 f1c862a99e00eb64d2147355f1cf312be3f13bb0, PR #294 c5b8dfba9edf99b374789c594959992d0090bbbf, PR #296 2f1b4ba3070306f661c0b1aea9acd0f8f2591c37. Verdict: PR #310 CHANGES_REQUESTED. -->

# JH-R018 — Claude independent QA acceptance and security release decisions

- **Task:** JH-R018-CLAUDE-QA-ACCEPTANCE
- **Agent / role:** Claude (Opus 5.5), principal security architect and independent reviewer
- **Mode:** read-only source review. The one authorized GitHub write is status-report publication to branch `jh-agent-report-claude`.
- **Not done:** no source edits, merges, approvals, review submissions, comments, live providers, credentials or deployment.
- **Date:** 2026-12-04 (UTC)
- **Builds on:** JH-R012, JH-R016 and JH-R017, which are unchanged unless corrected here.

**Evidence tags used throughout:**
- **[TESTED]** I ran it in this session.
- **[SOURCE]** I read it in exact source or config.
- **[DERIVED]** Reasoning from the above.
- **[ASSURANCE]** A property claimed under stated assumptions. It is not a test result.

---

## 0. Outcome

1. **PR #310 at `f1c862a`: CHANGES_REQUESTED, with two small evidence-integrity corrections.**
   - The lane is well built, test-only and least-privilege. It passed for me twice, including inside a network namespace with no network, with byte-identical manifests.
   - Its manifest reports `githubWritesObserved: 0`, but nothing in the lane ever observes or counts GitHub writes. The value is a hard-coded constant.
   - Its in-process network guard is bypassed by `worker_threads` and `process.binding('tcp_wrap')`. I demonstrated both.
   - Neither issue is a production risk. Both overstate what the evidence proves, which the project's evidence rules forbid.
2. **PR #296 is unchanged at `2f1b4ba`. The SHA-1 self-report gate has not landed.** The R017 verdict stands: do not merge this head.
3. **SHA-1 policy:** C+D stands. The self-report gate is a **weaker interim control, not R011's "independently verified trust source"**. Exact guarantees, non-guarantees and the Q3 provenance procedure are in §2.
4. **Branch protection:**
   - The real gaps are no required approvals, no required checks, force-push allowed, admin bypass open, and repository auto-merge on.
   - Issue #94's "deletions allowed" and "up-to-date disabled" are false alarms. They come from a token that cannot read branch protection.
5. **Status reports:** published to `jh-agent-report-claude` (R017 backfill first, then R018). Commit SHAs are in §6.

---

## 1. Verified refs [TESTED, 2026-12-04 ~06:30Z]

| Ref | Live | Expected |
|---|---|---|
| `main` | `cb97f9330c4a370630460a6191822fdadb14bc58` | match |
| PR #310 | head `f1c862a99e00eb64d2147355f1cf312be3f13bb0` (`chatgpt/jh-qa-offline-001`), base and merge-base `cb97f93`, draft, `clean`. 7 files, +1400/−0. 3 commits (`ac45506`, `5e8ee83`, `f1c862a`). Opened by `github-actions[bot]`; commits authored by the repository owner | match |
| PR #294 | head `c5b8dfba9edf99b374789c594959992d0090bbbf`, draft, `clean` | match; still **unreviewed** at this head |
| PR #296 | head `2f1b4ba3070306f661c0b1aea9acd0f8f2591c37`, draft, `clean`, last updated 04:26:59Z | match; **SHA-1 gate not landed** |

**Pairwise merges [TESTED]:**
- `git merge-tree` is clean for #310+#296, #310+#294, and #310 on top of the #296+#294 combination. The triple tree is `4fbb79b2…`.
- On the triple tree, offline (`unshare -rn`, `env -i`, empty `HOME`):
  - `qa:offline`: success, 107/107.
  - `npm test`: 593 tests, 590 pass, 3 skipped, 0 fail.
  - lint: 0.

---

## 2. Part A — PR #310 security review at `f1c862a`

### 2.1 What it changes [SOURCE]

| File | Kind |
|---|---|
| `.github/workflows/offline-qa.yml` | New CI workflow |
| `scripts/offline-network-guard.mjs` (+ `.test.mjs`) | Test infrastructure |
| `scripts/run-offline-qa.mjs` | Test runner and manifest writer |
| `src/qa/offline-acceptance.test.ts` | Test only |
| `package.json` | Adds the `qa:offline` script, nothing else |
| `README.md` | Documentation |

- **No production source file changes.** Nothing under `src/` outside `src/qa/*.test.ts`. No dependency or lockfile changes.
- **Scope verdict:** within Q1. No production behavior changes.

### 2.2 Test evidence

| Check | Result | Tag |
|---|---|---|
| CI at exact head | `offline-qa (ubuntu-latest)` and `offline-qa (windows-latest)` success; `test-and-build` ×2, CodeQL and Analyze success | [TESTED via check-runs API] |
| Local `qa:offline`, network available | `success: true`, 107/107, 8/8 scenarios, 0 unexpected network attempts, 8 expected blocked probes, 12 fake provider calls, all gates true | [TESTED] |
| Local `qa:offline` in a network namespace with no network | Identical result | [TESTED] |
| Repeatability | The two manifests are **byte-identical** apart from `platform` | [TESTED] |
| `npm test` (full) | 533/533 pass, 0 skipped. Lint 0 | [TESTED] |
| Windows | CI only. PR body reports a Windows Node 26.5 local run (REPORTED, not verified) | [TESTED CI] / UNVERIFIED local |

**Tests passed ≠ isolation guaranteed.** The results above show that the code paths these 8 files exercise made **no call through the instrumented Node network APIs**. They do **not** show that the lane cannot reach the network. See §2.3.

### 2.3 Network guard: what it actually guarantees

**Mechanism [SOURCE]:**
- The guard is loaded with `NODE_OPTIONS=--import=<guard>` into the test-runner child and every Node descendant that inherits that environment.
- It replaces these with throwing blockers: `fetch`, `http`/`https` `request` and `get`, `http2.connect`, `tls.connect`, `dgram.createSocket`, `dns.*` and `dns.promises.*`, and `WebSocket`.
- It wraps `net.connect`, `net.createConnection` and `net.Socket.prototype.connect`, allowing only local IPC paths.

**Bypass probes [TESTED]:**
- I loaded the guard exactly as the runner does, then tried to connect to `127.0.0.1:9`.
- A result of `ECONNREFUSED` means the OS connect really happened, so the guard did not intercept it. `ERR_OFFLINE_QA_NETWORK_BLOCKED` means the guard intercepted it.

| Path | Result | Reaches the OS network stack? |
|---|---|---|
| Child `node` inheriting the environment | `ERR_OFFLINE_QA_NETWORK_BLOCKED` | No |
| Child `node` with `env: {}` | `ECONNREFUSED` | **Yes, bypass** |
| Non-Node child (`bash /dev/tcp`) | Connection refused by the OS | **Yes, bypass** |
| `worker_threads.Worker` (eval) | `ECONNREFUSED` | **Yes, bypass (in-process)** |
| `process.binding('tcp_wrap')` | Raw `TCP` handle constructed, `connect` available | **Yes, bypass path exists** |
| `net.connect({ path: '/any/unix.sock' })` | Allowed by design | Local only, but a Unix socket can front a proxy. The lane saw 32 local IPC connections from test-runner and `tsx` IPC |

**Guarantee [ASSURANCE]:** Node-level code in the 8 listed test files and their imports cannot use the **patched** Node APIs to reach the network without the attempt being blocked and counted.

**Not guaranteed:**
- Child processes with a scrubbed environment, or non-Node child processes. One test (`adapter.test.ts`, "keeps command-runner conversion behavior intact") does spawn `node -e`, which inherits the environment and therefore the guard.
- Worker threads.
- Deprecated raw bindings.
- Native addons.
- Unix-socket proxies.
- CI bootstrap: checkout, `setup-node` and `npm ci` run online, as the README says.

The PR's own `unqualifiedAreas` and README disclose the native-code, unpatched-transport and bootstrap limits honestly. **They do not name worker threads or `process.binding`, which are plain in-process JavaScript paths.**

**Mitigating facts [SOURCE]:**
- The runner's child environment contains only `PATH`, `NODE_ENV`, `NODE_OPTIONS`, the metrics path and the temp variables. No provider or GitHub credentials reach the tests. Even a bypassed connection could not authenticate to a real provider or to GitHub.
- None of the 8 files imports `src/index.ts`, `src/openai.ts`'s module client, `src/github.ts`, or `repo.ts`. None uses workers.
- **[DERIVED]** So the real exposure of today's lane is negligible. The defect is in what the manifest and README **claim**, not in what currently happens.

### 2.4 Fake-provider isolation [SOURCE + TESTED]

- Knights scenarios inject a `RoundOneRegistryLike` fake. The production `providerRegistry.get` is temporarily replaced with a counting thrower, and the manifest counts `productionRegistrySelections: 0`. Good. This works at the registry layer, so a direct import of a provider adapter would get past it. The network guard and the missing credentials are the second and third layers.
- The automation scenarios use mock planner, Codex and Copilot ports with counters (4/5/1, asserted).
- The invalid-charter scenario proves zero registry selections and zero adapter calls before validation fails.
- `src/providers/providers.test.ts` uses injected clients, per the runner's scope note. I did not inspect every case in it (NOT PERFORMED).

### 2.5 Secret canary and redaction [SOURCE]

- The canary `sk-offline-canary-1234567890` is assembled from parts, so the literal does not sit in source.
- The test asserts the Round One evidence packet does not contain the canary and that the OpenAI response shows `[REDACTED]`.
- The runner prints only the JSON manifest. Raw child stdout and stderr are not printed, so failed test output (which could contain fixture text) is not echoed to CI logs; only test names are, in `failedAssertionIds`. Good.
- **Gap (non-blocking):** no check that the canary is absent from the **manifest file and runner stdout**. The canary is checked only in the packet.

### 2.6 Evidence manifest integrity and source binding [SOURCE]

- **R-1 (required):** `githubWritesObserved` is initialized to `0` and **never incremented anywhere** (`src/qa/offline-acceptance.test.ts:52`, asserted at `:254`). The gate `noGitHubWritesInFixtures` therefore reduces to `noWritePortsExposed`. That value comes from a name regex (`/merge|publish|issue|github/i`) applied to the keys of three mock ports. The manifest's `githubMutationCounts` also reports literal `0`s for issue, approval, merge, closure and deletion. These figures look like observations but are constants.
- **Source binding:**
  - `sourceCommitSha` comes from `JACKHAMMER_QA_SOURCE_COMMIT_SHA` when set, otherwise `HEAD`. It is only checked to be **an ancestor of** the checked-out commit. In `pull_request` CI the checked-out commit is the merge ref, and the manifest records it separately as `checkedOutCommitSha`, which is good.
  - Any ancestor, including old `main`, would pass the `sourceCommitResolved` gate. The tested **tree** is not recorded.
  - Today's base equals `main`, so tree(merge) = tree(head) **[DERIVED]**, and the binding is correct for this run.
  - **N-2 (non-blocking):** add `testedTreeSha` (`HEAD^{tree}`), and mark `sourceCommitSha` as tree-equal or ancestor-only.
- **Clean-worktree gate:** a real before/after `git status --porcelain` check **[TESTED]**. It also correctly flagged my symlinked `node_modules` until I excluded it locally.
- **Persistence:** the manifest is written to the OS temp directory and printed. CI does not upload it as an artifact and nothing hashes it, so its only durable copy is the job log.
- **N-3 (non-blocking):** upload it as an artifact with a SHA-256 recorded in the step summary.

### 2.7 Determinism [TESTED]

- Fixed clocks and run IDs.
- Repeat-run equality is asserted inside the test and confirmed across my two separate runs (identical manifests).
- No `Math.random` or `Date.now` in the QA test file **[SOURCE]**.

### 2.8 Windows and Linux differences [SOURCE]

- The guard's IPC allowance is OS-specific: Windows allows `\\.\pipe\` and `\\?\pipe\`; POSIX allows **any** absolute path or abstract socket (`\0…`).
- POSIX is therefore looser: any Unix-domain socket is allowed.
- Both CI jobs pass. No platform-skipped tests (`skipped: 0` is a gate).

### 2.9 Production provider or GitHub write paths

None are invoked **[SOURCE + DERIVED]**:
- No imports of `index.ts`, `github.ts` or the OpenAI module client.
- No credentials in the environment.
- The registry thrower count is 0.

### 2.10 CI workflow permissions [SOURCE]

- Trigger is `pull_request`, not `pull_request_target`, plus `workflow_dispatch`.
- Workflow- and job-level `permissions: contents: read`.
- No secrets referenced. 15-minute timeout.
- `fetch-depth: 0` is needed for ancestry checks.
- `actions/checkout@v4` and `actions/setup-node@v4` are tag-pinned, not SHA-pinned. That matches existing repository convention; non-blocking N-4.
- **No unintended permissions.**

### 2.11 PR310_SECURITY_VERDICT

**CHANGES_REQUESTED at `f1c862a99e00eb64d2147355f1cf312be3f13bb0`.** Minimal corrections:

- **R-1:** Make GitHub-write evidence truthful. Either:
  - (a) wire a counting recorder into each GitHub-write-capable port the fixtures could reach and count real invocations, or
  - (b) remove `githubWritesObserved` and `githubMutationCounts` from the metrics and manifest, rename the gate to `noGitHubWritePortsExposed`, and state that writes are excluded by construction, not observed.

  Option (b) is smaller and acceptable.
- **R-2:** Close or disclose the in-process bypasses. Either:
  - (a) in the guard, replace `worker_threads.Worker` with a blocker and make `process.binding` / `process._linkedBinding` throw for `tcp_wrap`, `udp_wrap`, `pipe_wrap`, `tls_wrap`, `cares_wrap` and `js_stream`, adding these to the guard self-test and negative probes, or
  - (b) at minimum, list "worker threads, `process.binding` raw handles, child processes started with a scrubbed environment, and non-Node child processes" in `unqualifiedAreas` and the README.

  Option (a) is preferred and is about 15 lines.

Everything else is PASS-quality. After R-1 and R-2, a re-review should only need the delta.

**Non-blocking items:**
- N-1: canary absence check on manifest and stdout.
- N-2: `testedTreeSha`.
- N-3: manifest artifact plus hash.
- N-4: SHA-pin actions.
- N-5: run the Linux CI job under an OS network namespace or container (`--network none`) after `npm ci`, which would give a real OS-level Q1-2 guarantee. Runner user-namespace availability is UNKNOWN.

---

## 3. Part B — Release security decisions

### 3.1 Self-report gate versus R011 [ASSURANCE statements, precisely scoped]

R011 asked for "provenance of a vetted collision-detecting Git build … from an operator-controlled, **independently verified trust source**." **The self-report gate is not that.** It is a weaker interim control. Christopher placed it at merge time on the R012 decision card, and R011's requirement moves to Q3 and Q4 (it is not removed).

**The self-report gate DOES provide:**
- **G-1:** For a SHA-1 repository, no `cat-file`, provider transmission or GitHub mutation happens unless the operator-chosen absolute Git executable (outside the repository, sanitized environment) prints exactly one `SHA-1: SHA1_DC` line from `git version --build-options`.
- **G-2:** Builds that **honestly** report a non-detecting backend (OpenSSL, BLK or Apple) or that predate the field (Git < 2.50) are refused. That is fail-closed, deterministic and has no bypass.
- **G-3:** **If** the binary truly is a SHA1DC build, every verified commit, tree and blob is hashed through it by `git hash-object`. An object matching a **known** collision-attack class makes Git exit non-zero, and #296 maps that to `OutboundContentError` before egress.
- **G-4:** The check and its output are recordable run evidence. Recording them is a required acceptance item.

**The self-report gate CANNOT provide:**
- **N-1:** Cryptographic attestation. Nothing binds the printed string to the binary's origin, and a modified or malicious binary can print it.
- **N-2:** An independent trust source. The claim comes from the very component it qualifies.
- **N-3:** SHA-1 collision **resistance**. Unknown differential classes may evade SHA1DC.
- **N-4:** Protection against swapping the binary between the check and later calls. Only OS path permissions mitigate that.
- **N-5:** Binding of the Windows `cmd\git.exe` launcher to the `mingw64\bin\git.exe` it runs.
- **N-6:** Repository identity (Plane 2). It does not prove the analyzed commit is the one GitHub or reviewers see.

### 3.2 Independent Git-binary provenance required before Q3 (P-1, operator-recorded)

Record the following in the Q3 activation evidence for the exact `GIT_EXECUTABLE_PATH`. Each item is a pass/fail line.

**Windows (Git for Windows):**
1. Resolve the real binary. For `cmd\git.exe`, the target is `<install>\mingw64\bin\git.exe`.
2. Run `Get-AuthenticodeSignature` on **both** the launcher (if configured) and the real binary.
   - Required: `Status = Valid`, and the signer certificate subject matches the Git for Windows publisher.
   - The expected subject must be captured once from an installer whose SHA-256 matches the checksum published on the official Git for Windows GitHub release. It must not be taken from the binary under test (ASSUMPTION until first recorded).
3. Record SHA-256 of both files, `git version`, and `--build-options`, which must contain `SHA-1: SHA1_DC`.
4. ACL check: the service account cannot write to the install directory (`icacls`). No `Users:(M)` or `(F)`.

**Linux:**
1. Resolve the path: `readlink -f`.
2. Find the owning package: `dpkg -S` (or `rpm -qf`).
3. Run `dpkg --verify <pkg>` (or `rpm -V` plus `rpm -K` on the source package). It must produce no output.
4. Confirm the package source's repository signing key is the distro's or an explicitly approved PPA's (`apt-cache policy git`; trusted keyring entry). Package version must be ≥ 2.50, and `--build-options` must contain `SHA-1: SHA1_DC`.
5. Record SHA-256 of the binary.
6. The binary and its directory are root-owned and not writable by the service user.

**Both platforms:** operator name, UTC timestamp, host. Re-record after any Git update.

At **Q4**, this becomes an automated pre-flight check that fails closed, run on every start and comparing against the recorded allowlist.

### 3.3 Go/no-go acceptance conditions

**(1) Human merge of PR #294**

GO only if all of the following hold:
- **(a)** A fresh independent exact-head review at `c5b8dfba…` returns PASS (Claude; Codex optional). R003 is stale.
- **(b)** At merge time the head is still `c5b8dfb` and `main` is still `cb97f93` (or the combined-tree check below is redone).
- **(c)** Exact-head CI is green: `test-and-build` ×2 and CodeQL (already green **[TESTED]**).
- **(d)** Merge by squash or merge commit, with no rebase or force-push.
- **(e)** Post-merge check: if `main` was unchanged, `git rev-parse main^{tree}` equals the #294 tree **`6afeaad9fa6afad4c14641d919f5fcdb23e466e8`**.
- **(f)** Known residuals are accepted in writing and carried to JH-SAFE-001: `DRY_RUN` fails open on `""` and typos; `ensureLabels()` writes in DRY_RUN; the misleading "continuation posted" DRY_RUN log.

NO-GO if the head changes without re-review.

**(2) SHA-1 gate on PR #296**

GO for merge only after all of the following:
- **(a)** New commits on top of `2f1b4ba`, with no rebase, implementing R012 §6 exactly, including the CRLF rule, `non-collision-detecting-SHA-1:` ignored, a stable error and no bypass.
- **(b)** The R012 §10 negative tests 1–11, with spies proving zero `cat-file`, provider and GitHub calls on every rejection.
- **(c)** CI shows the real SHA-1 self-repository snapshot passing on Linux and Windows with a Git that reports `SHA1_DC`. If the runner's Git is older than 2.50, CI fails and Git is pinned; it never skips.
- **(d)** `.env.example` and error text use G-/N- wording: "self-reported", "detects known collision-attack classes", "not collision resistant", "not an attestation".
- **(e)** The run evidence or log records the `--build-options` output.
- **(f)** A fresh exact-head review PASS.
- **(g)** A combined-tree check against then-current `main` (merge-tree, then lint, build, test and `qa:offline` if #310 has merged).
- **(h)** If GitHub requires "Update branch", the update commit's tree equals the tree tested in (g).

**(3) Merge of PR #310**

GO after all of the following:
- **(a)** R-1 and R-2 are fixed as new commits.
- **(b)** A delta re-review PASS.
- **(c)** Both `offline-qa` jobs, `test-and-build` and CodeQL are green at the new head.
- **(d)** The manifest from CI shows `success: true`, 0 skipped, 0 unexpected attempts, and the `sourceCommitSha` / `checkedOutCommitSha` pair is recorded.

It is independent of #294 and #296: no overlapping files, clean merges **[TESTED]**. After it merges, add `offline-qa (ubuntu-latest)` and `offline-qa (windows-latest)` as required checks.

**(4) Entering Q2 staging**

GO only if all of the following hold:
- **(a)** The run ref contains #296 **with** the SHA-1 gate. Running `main` at `cb97f93` with any real key is NO-GO because it uploads a raw working-tree ZIP to OpenAI Files even in DRY_RUN **[SOURCE, R017]**.
- **(b)** The `qa:offline` lane passes on that exact ref.
- **(c)** The only GitHub credential is a fine-grained token for one throwaway sandbox repository. No token can write to this repository.
- **(d)** The sandbox has no auto-merge or Dependabot workflows, or Actions is off there.
- **(e)** A launcher refuses to start unless `DRY_RUN` is exactly `true`. Until JH-SAFE-001 lands, this compensates for the fail-open parser.
- **(f)** Model-generated issues are never assigned to agents (no #297 yet).
- **(g)** The run records commit, object format, Git path, `--build-options` output and coverage counts.
- **(h)** The provider budget cap is set.
- **(i)** The sandbox audit log is diffed after each run. Only `ensureLabels` label creation is an accepted write.

Q2 does **not** require P-1 provenance, branch-protection changes, JH-SAFE-001 or #297, because credential isolation is the primary control.

**(5) Q3 and Q4 activation**

**Q3** GO only if all of the following hold:
- #296 (with the gate), #294 and #310 are merged with exact-head reviews.
- JH-SAFE-001 is merged: strict booleans, `ensureLabels` guarded, `sha`-pinned merges, verified merge response, refusal on draft, fork, unknown mergeability or base mismatch.
- #297 admission is merged.
- The real branch-protection gaps (§4) are closed.
- P-1 provenance (§3.2) is recorded.
- `FULL_AUTOPILOT`, `AUTO_APPROVE_PR` and `AUTO_MERGE_PR` are all false.
- The token is least-privilege.
- Q2 has passed on the same ref.

**Q4** is NOT approved. It requires all of Q3, plus:
- Exact-head-pinned automated merges with **verified merge outcomes**: re-read the PR and `main`; `merged: true`; the merge commit is on `main`; the tree equals the evaluated tree.
- An independent reviewer identity, with enforce-admins on.
- Automated P-1.
- Plane 2 expected-SHA binding.
- WAL and idempotency, retry and quarantine, self-modification approval, allowlists and evidence authority, each merged as a separate reviewed workstream.

---

## 4. Issue #94: the real operator settings [TESTED live API, R017 §3]

**Audit limitation:**
- `controls-audit.yml` uses `GITHUB_TOKEN` (`contents: read`), which cannot read branch protection.
- `gh api … || true` keeps GitHub's error JSON on stdout, so every check reads as FAIL.
- The report is therefore uninformative in both directions: it cannot show either drift or compliance.

| Item | Live state | Needs Christopher? |
|---|---|---|
| Required approving reviews | 0 | **Yes.** Set to 1, and decide on admin bypass, because a sole maintainer cannot approve their own PR |
| Required status checks | none (`contexts: []`) | **Yes.** Add `test-and-build` and `CodeQL` now. Add `windows-repository-tests` after #296 and `offline-qa (…)` ×2 after #310 |
| Force pushes | allowed | **Yes.** Turn off |
| Enforce admins | off | **Decision.** Keep off until a second reviewer exists; turn on for Q4 |
| Dismiss stale approvals / require approval of the most recent push | off (not set) | **Yes.** Turn on to enforce exact-head approval |
| Repository "Allow auto-merge" | **on** | **Yes.** Turn off until Q4 |
| Actions "Allow GitHub Actions to create and approve pull requests" | UNKNOWN (the settings API is blocked to me) | **Check.** Turn off |
| `pull_request_target` default block | enforced since 2026-12-02 | **No action.** Keep it |
| Up-to-date branches (`strict`) | already **on** | No. The audit's FAIL is false |
| Branch deletion | already **blocked** | No. The audit's FAIL is false |
| controls-audit itself | blind | **Decision.** Retire it, or give it an admin-read fine-grained token as a secret |

---

## 5. Return fields

```
PR310_REVIEWED_HEAD: f1c862a99e00eb64d2147355f1cf312be3f13bb0 (base cb97f9330c4a370630460a6191822fdadb14bc58)

PR310_SECURITY_VERDICT: CHANGES_REQUESTED.
  R-1 githubWritesObserved / githubMutationCounts are constants, never observed. Instrument them, or rename
      to "no write ports exposed" and drop the counts.
  R-2 Guard bypassed in-process by worker_threads and process.binding('tcp_wrap') [TESTED]. Block them,
      or at minimum disclose them.
  Otherwise sound: test-only, contents:read, pull_request trigger, no secrets, no production paths,
  credential-free child env, deterministic (identical manifests), passes offline [TESTED].
  Tests passed != OS-level isolation: the guard is Node API instrumentation, not a sandbox.

Q1_RELEASE_BLOCKERS: #310 R-1, R-2. Q1 can still run today from the PR head as non-merged QA.
  The lane does not cover snapshot/egress (repo.ts) code; those Q1 tests live in #296's suite.

SHA1_GATE_DISPOSITION: NOT LANDED (#296 still 2f1b4ba). Merge-time requirement = self-report gate
  (G-1..G-4), explicitly NOT R011's independently verified trust source (N-1..N-6). P-1 operator-recorded
  Authenticode/package provenance before Q3; automated before Q4.

Q2_Q3_Q4_GATES: §3.3 (4) and (5). Q2 = #296-with-gate ref + qa:offline green + sandbox-only token +
  DRY_RUN=true launcher + no agent assignment + audit-log diff. Q3 = all merges + JH-SAFE-001 + #297 +
  branch protection + P-1. Q4 = not approved; sha-pinned merges with verified outcomes + independent
  reviewer + automated P-1 + Plane 2 + the separate workstreams.

PR294_MERGE_REVIEW_REQUIREMENTS: fresh exact-head review PASS at c5b8dfb; head/main unchanged at merge;
  CI green; no rebase; post-merge main^{tree} == 6afeaad9fa6afad4c14641d919f5fcdb23e466e8 if main
  unchanged; written acceptance that DRY_RUN fail-open and ensureLabels move to JH-SAFE-001.

STATUS_COMMIT: see §6.

NEXT_COMMANDER_ACTION: (1) Assign Claude the exact-head review of #294 @ c5b8dfb. (2) In parallel,
  assign #310 R-1/R-2 fixes (new commits) and the #296 SHA-1 gate (new commits on 2f1b4ba).
  (3) Christopher applies the §4 settings marked "Yes".
```

## 6. Status publication

- **Branch:** `jh-agent-report-claude`, newly created as an **orphan** branch. It holds only `agent-reports/claude/**` and contains no source and no workflow files, so pushes to it trigger no Actions workflows [DERIVED from GitHub's rule that push workflows come from the pushed commit].
- **Commit 1 (R017 backfill):** `a5a2053d65485e1fe63b93062c335126d6a57c47`.
- **Commit 2 (this R018 report):** the commit that adds this file. Its SHA is reported in the thread reply.
- There was no force-push, and nothing was written to `main` or any other branch.

## 7. Evidence classification

**[TESTED]**
- Refs and PR metadata.
- Check runs at `f1c862a`.
- `qa:offline` local, online and offline, with identical manifests.
- `npm test` 533/533 and lint at `f1c862a`.
- Triple merge tree `4fbb79b2…`: qa:offline 107/107 and 593 tests offline.
- The guard bypass probes.
- Branch-protection API state (from R017; refs unchanged).

**[SOURCE]**
- The #310 diff.
- The constant `githubWritesObserved`.
- Source-binding logic.
- Workflow permissions.
- The `main` ZIP-upload path.

**[DERIVED]**
- Negligible current exposure despite the bypasses.
- Tree(merge) = tree(head) for the current base.

**[ASSURANCE]**
- G-1 to G-4 and the guard's scoped guarantee.

**ASSUMPTION**
- The Git for Windows signer subject is to be captured from a checksum-verified installer.

**UNKNOWN**
- Actions "create and approve PRs" setting.
- Runner user-namespace support.
- Local Windows reproduction.

**NOT PERFORMED**
- A full read of `providers.test.ts` and `automation*.test.ts`.
- The #294 exact-head review.
- Any merge, approval, review submission, comment, settings change or provider call.
