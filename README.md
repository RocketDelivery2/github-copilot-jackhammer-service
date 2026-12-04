# GitHub Copilot JackHammer Service

[![CI](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/actions/workflows/test-and-build.yml/badge.svg)](https://github.com/RocketDelivery2/github-copilot-jackhammer-service/actions/workflows/test-and-build.yml)

> ⚠️ **Public repository.** Never commit `.env`, OpenAI keys, GitHub tokens, passwords, Copilot credentials, logs containing secrets, or Octopus sensitive values. Use Octopus sensitive variables or local environment variables for all secrets.

**GitHub Copilot JackHammer Service** is a long-running repo automation service that uses OpenAI/ChatGPT to read a live codebase snapshot, generate or rebalance a prioritized Copilot command queue, and then drive GitHub Copilot coding agent end-to-end — from issue creation through PR approval, merge, branch deletion, and issue close.

It starts in **safe mode** (`DRY_RUN=true`) and supports optional **full autopilot** when explicitly configured.

---

## How it works

```text
OpenAI/ChatGPT reads the latest repo snapshot
  -> generates or rebalances a prioritized Copilot command queue
  -> JackHammer creates one GitHub issue at a time
  -> optionally assigns Copilot coding agent (AUTO_ASSIGN_COPILOT=true)
  -> waits for Copilot PR / checks / comments / questions
  -> sends blockers, questions, and logs back to ChatGPT
  -> posts continuation instructions back to Copilot
  -> approves, merges, closes issue, and deletes feature branch if configured
  -> syncs main
  -> uploads latest codebase snapshot
  -> starts the next queue item
```

---

## Safety controls

- Deduplicates issues by deterministic task hash.
- Excludes `.git`, `node_modules`, build output, env files, lock files, media, and large binaries.
- Limits context by `MAX_CONTEXT_FILES` and `MAX_CONTEXT_BYTES`.
- Supports `DRY_RUN=true` (default) — no GitHub writes occur.
- **By default, JackHammer starts in safe mode with `DRY_RUN=true` and does not merge PRs.**
- When `FULL_AUTOPILOT=true`, `AUTO_MERGE_PR=true`, and GitHub permissions allow it, JackHammer can approve, merge, close issues, and delete feature branches automatically.
- **JackHammer cannot bypass GitHub branch protection, required checks, organization rules, token limits, or missing Copilot cloud-agent access.**

---

## Automation runbooks

- [Scheduled run troubleshooting](./docs/operations/scheduled-run-troubleshooting.md)
- [Automation governance notes](./docs/operations/automation-governance.md)

These notes cover the expected failure modes for scheduled runs and the operations this repo intentionally keeps manual.

## Knights of the Round Table

JackHammer includes a bounded multi-provider discussion foundation called
**Knights of the Round Table**. It is designed for important decisions that
benefit from independent AI perspectives, explicit disagreement, and human
control. See [`docs/knights-round-table.md`](./docs/knights-round-table.md) for
the current Round One evidence contract and the future toggled discussion
model.

The first external repository planned for JackHammer validation is
**TeamBuilder**. Validation must begin in read-only or dry-run mode against an
explicit repository identity; selecting a test target does not grant
JackHammer permission to change that repository.

---

## Quick start

```bash
cp .env.example .env
# edit .env with your keys and repo details
npm ci
npm run doctor
npm run once
npm run dev
```

---

## Next steps after cloning

See [`docs/NEXT_STEPS.md`](./docs/NEXT_STEPS.md) for the full ordered workflow:

1. Pull latest main and validate locally (`npm ci`, `npm test`, `npm run build`, `npm run lint`)
2. Apply repository About metadata (`npm run repo:metadata`)
3. Add GitHub Actions CI (`.github/workflows/test-and-build.yml`)
4. Configure branch protection after CI is green
5. Start a safe dry run (`DRY_RUN=true`)
6. Create one real queue issue (`DRY_RUN=false`, `RUN_ONCE=true`)
7. Enable Copilot assignment and full autopilot only after the single-item flow works

---

## Offline QA (Q1)

Run `npm run qa:offline` (Windows: `npm.cmd run qa:offline`) after dependencies
are installed. Q1 supports Node 22 on Windows and Linux and reuses the existing
Node test runner with deterministic fake provider adapters and mock planner,
Codex, and Copilot ports. It does not invoke the production CLI or expose
production GitHub mutation ports.

The command writes a sanitized JSON manifest to a newly created directory in
the operating system's temporary directory and prints its path. Schema version
3 records the exact source commit, fixture version, platform and Node version,
per-scenario pass/fail/skip results, explicit fake-fixture provider counts, plus
error and recovery outcomes. It records process-wide real-provider and GitHub
write totals as unmeasured (`null`); the fixture assertion only verifies that
its injected port object contains the expected planner, Codex, and Copilot
ports. A passing manifest requires a clean working tree before and after the
test run so the reported source commit identifies the tested source. Expected
network-denial probes and local test-runner IPC are counted separately from
unexpected outbound attempts.

CI runs the same lane on `ubuntu-latest` and `windows-latest` with read-only
repository permissions. Dependency installation and CI bootstrap require
network access before tests start. During QA, instrumented Node fetch,
HTTP(S)/HTTP2, DNS module and resolver instance methods (including promise
resolvers), TCP/TLS and UDP entry points are blocked. Worker thread creation is
disabled in the QA process because an independent isolate is outside the
instrumented boundary. Local IPC is permitted. The guard does not cover direct
`process.binding()` calls, native addons, or arbitrary native child processes;
it is not an OS-level network sandbox and does not qualify production
provider/GitHub integration or arbitrary native/unpatched transports.

## Environment variables

See [`.env.example`](./.env.example) for the full reference.

### Safe dry-run (default)

```dotenv
OPENAI_API_KEY=sk-your-openai-api-key
OPENAI_MODEL=gpt-5.2
GITHUB_TOKEN=github_pat_your-token
GITHUB_OWNER=RocketDelivery2
GITHUB_REPO=github-copilot-jackhammer-service
REPO_URL=https://github.com/RocketDelivery2/github-copilot-jackhammer-service.git
BASE_BRANCH=main
DRY_RUN=true
RUN_ONCE=true
FULL_AUTOPILOT=false
AUTO_ASSIGN_COPILOT=false
COPILOT_ASSIGNEE=
AUTO_APPROVE_PR=false
AUTO_MERGE_PR=false
AUTO_DELETE_BRANCH=false
CLOSE_ISSUE_AFTER_MERGE=false
COMMENT_ON_COPILOT_QUESTIONS=true
BRAIN_FALLBACK_ENABLED=true
MAX_RUNTIME_HOURS=24
MERGE_METHOD=squash
```

### Full autopilot

```dotenv
DRY_RUN=false
RUN_ONCE=false
FULL_AUTOPILOT=true
AUTO_ASSIGN_COPILOT=true
AUTO_APPROVE_PR=true
AUTO_MERGE_PR=true
AUTO_DELETE_BRANCH=true
CLOSE_ISSUE_AFTER_MERGE=true
COMMENT_ON_COPILOT_QUESTIONS=true
BRAIN_FALLBACK_ENABLED=true
MAX_RUNTIME_HOURS=24
LOOP_INTERVAL_SECONDS=120
PR_POLL_SECONDS=90
MAX_CONTINUATIONS_PER_ITEM=8
MERGE_METHOD=squash
```

---

## GitHub token permissions

Fine-grained PAT scoped to the configured target repository (the default is `RocketDelivery2/github-copilot-jackhammer-service`):

| Permission | Level |
|---|---|
| Actions | Read |
| Checks | Read |
| Commit statuses | Read |
| Contents | Read and Write |
| Issues | Read and Write |
| Metadata | Read-only |
| Pull requests | Read and Write |
| Administration *(optional)* | Read and Write |

---

## Finding the Copilot assignee login

1. Create a temporary issue in the repository selected by `GITHUB_OWNER` and `GITHUB_REPO`.
2. Manually assign it to **Copilot** in the GitHub UI.
3. Run, replacing the repository value when JackHammer is servicing a different target:

```bash
gh issue view <issue-number> --repo RocketDelivery2/github-copilot-jackhammer-service --json assignees
```

4. Copy the returned `login` value into your `.env`:

```dotenv
AUTO_ASSIGN_COPILOT=true
COPILOT_ASSIGNEE=<exact-copilot-agent-login>
```

---


---

## Automated GitHub Discussions writer

JackHammer includes a production-safe discussion writer pipeline that is **disabled by default**.

### What it does

- Collects recent repository activity (releases, merged PRs, closed issues, commits, docs context)
- Skips publishing when there are no material changes
- Selects one discussion type (release, weekly update, feature spotlight, architecture, roadmap, or community question)
- Generates a validated draft (title, markdown body, hashtags, references, rationale)
- Prevents duplicates with deterministic content keys and hidden markers
- Writes preview output to `.ai/discussion-preview.md`
- Publishes only when explicitly enabled

### Core controls

```dotenv
DISCUSSIONS_ENABLED=false
DISCUSSIONS_AUTO_PUBLISH=false
DISCUSSIONS_CATEGORY_SLUG=general
DISCUSSIONS_MAX_PER_RUN=1
DISCUSSIONS_ACTIVITY_WINDOW_DAYS=14
DISCUSSIONS_MIN_DAYS_BETWEEN_POSTS=7
DISCUSSIONS_MIN_MATERIAL_CHANGES=1
DISCUSSIONS_STATE_FILE=.ai/discussions-state.json
DISCUSSIONS_DEFAULT_TYPE=auto
```

Rules:
- `DISCUSSIONS_ENABLED=false` disables generation and publishing.
- `DISCUSSIONS_AUTO_PUBLISH=false` keeps output preview-only.
- `DRY_RUN=true` always overrides publishing.
- Category resolution failures fail closed.

### Workflow

Use `.github/workflows/discussion-writer.yml` for:
- `workflow_dispatch`
- weekly schedule
- release published events

The workflow uses least-privilege permissions:

```yaml
permissions:
  contents: read
  discussions: write
  issues: read
  pull-requests: read
```

### Manual preview run

```bash
node --import tsx src/discussion-writer-cli.ts
```

### Recovery and rollback

- Immediate disablement: set `DISCUSSIONS_ENABLED=false`.
- Pause publishing only: set `DISCUSSIONS_AUTO_PUBLISH=false`.
- If publication fails, state is not marked as published.
- If duplicate detection is too strict/loose, adjust `DISCUSSIONS_MIN_MATERIAL_CHANGES` and `DISCUSSIONS_ACTIVITY_WINDOW_DAYS`.

## Behaviour notes

### Brain fallback (`BRAIN_FALLBACK_ENABLED`)

When enabled, if ChatGPT does not return a parseable next action or the queue is empty, the service falls back to re-reading the full repo snapshot and regenerating the queue from scratch rather than halting.

### Plan steps parsing

The service parses numbered `Plan Steps` blocks from the ChatGPT response body. Each step becomes a candidate queue item. Steps are deduplicated by hash before being written to GitHub Issues.

### Recommended Next PR parsing

If the ChatGPT response includes a `Recommended Next PR` section, the service promotes that item to the front of the queue for the current run.

### Notes section behaviour

`Notes:` in a generated Copilot command are for future sequencing guidance, cautions, blockers, and context that Copilot should **not** implement unless the `Goal` or `Tasks` sections explicitly say so. Every generated command includes at minimum:

```
Notes:
- None.
```

### ChatGPT-to-Copilot command translation

The service translates ChatGPT plan output into structured Copilot issue bodies using the canonical format:

```
Goal: <one-line summary>

Tasks:
- <step 1>
- <step 2>

Notes:
- None.
```

### Octopus Deploy variable support

All sensitive configuration can be injected via Octopus Deploy variables at deploy/run time instead of a `.env` file. See the [Octopus variables](#octopus-deploy-variables) section below.

---

## Copilot command example

```
Goal: Add input validation to the registration form.

Tasks:
- Validate that the email field is non-empty and matches RFC 5322 format.
- Validate that the password field meets the minimum length requirement.
- Return a 400 response with a descriptive error message on validation failure.
- Add unit tests for each validation rule.

Notes:
- None.
```

---

## Running forever

```bash
npm run dev
```

Or use Docker, pm2, or systemd. The service loops, sleeping for `LOOP_INTERVAL_SECONDS` between queue items.

---

## Uploading to GitHub (Windows PowerShell)

If starting from a downloaded ZIP:

```powershell
cd "$env:USERPROFILE\Downloads"
Expand-Archive .\github-copilot-jackhammer-service.zip -DestinationPath .\github-copilot-jackhammer-service -Force
cd .\github-copilot-jackhammer-service
npm ci
npm test
npm run build
npm run lint
git init
git add .
git commit -m "Initial GitHub Copilot JackHammer Service"
git branch -M main
git remote add origin https://github.com/RocketDelivery2/github-copilot-jackhammer-service.git
git push -u origin main
```

If origin already exists:

```powershell
git remote set-url origin https://github.com/RocketDelivery2/github-copilot-jackhammer-service.git
git push -u origin main
```

---

## Octopus Deploy variables

| Variable | Value / Sensitivity |
|---|---|
| `JackHammer.OpenAI.ApiKey` | **Sensitive** |
| `JackHammer.OpenAI.Model` | `gpt-5.2` |
| `JackHammer.GitHub.Token` | **Sensitive** |
| `JackHammer.GitHub.Owner` | `RocketDelivery2` |
| `JackHammer.GitHub.Repo` | `github-copilot-jackhammer-service` |
| `JackHammer.GitHub.RepoUrl` | `https://github.com/RocketDelivery2/github-copilot-jackhammer-service.git` |
| `JackHammer.GitHub.BaseBranch` | `main` |
| `JackHammer.Copilot.Assignee` | `<exact-copilot-agent-login>` |
| `JackHammer.FullAutopilot` | `true` |
| `JackHammer.DryRun` | `false` |
| `JackHammer.RunOnce` | `false` |
| `JackHammer.MaxRuntimeHours` | `24` |
| `JackHammer.MergeMethod` | `squash` |

---

## Branding

This project is intentionally named **GitHub Copilot JackHammer Service** throughout package metadata, generated issue bodies, labels, queue paths, and systemd service names.

---

## Continuous Improvement Automation

JackHammer ships a suite of scheduled workflows that continuously audit, review, and improve this repository. All workflows are **read-only by default** and are fully policy-compliant — they never bypass required reviews, branch protections, or CI checks.

### Workflows

| Workflow | File | Schedule | Purpose |
|---|---|---|---|
| Continuous Audit | `.github/workflows/continuous-audit.yml` | 3× daily (06:00, 14:00, 22:00 UTC) | Runs lint, tests, build, and basic security heuristics; creates a tracking issue when findings exceed the severity threshold |
| Architecture Review | `.github/workflows/architecture-review.yml` | Daily (03:00 UTC) + PR trigger | Detects Big-O risk patterns, large modules, high nesting, and coupling concerns; posts PR comments and uploads JSON artifact |
| Engineering Quality Review | `.github/workflows/engineering-quality-review.yml` | Daily (04:00 UTC) + PR trigger | Checks code smells, SOLID alignment, formatting consistency, and TypeScript `any` usage; posts PR comments and uploads JSON artifact |
| Improvement PR Bot | `.github/workflows/improvement-pr-bot.yml` | Daily (05:00 UTC) + `autofix` label | Selects the highest-priority item from `.github/improvement-backlog.yml` and opens exactly one improvement PR per run |
| Safe Automerge | `.github/workflows/safe-automerge.yml` | PR events + `workflow_dispatch` | Arms squash automerge **only** for automation-actor PRs that pass all safety gates; never self-approves or bypasses protections |

### Safety constraints

- **No self-approval.** The safe-automerge workflow does not approve PRs. It only arms GitHub's built-in automerge feature, which still requires all branch-protection rules and required-review checks to pass.
- **No force-merge.** Failing CI or unsatisfied required reviews always block the merge.
- **No bypassed protections.** All gates are additive. If a blocking label (`security`, `breaking-change`, `do-not-merge`) is present, automerge is not armed regardless of other conditions.
- **Audit-only.** The continuous-audit, architecture-review, and engineering-quality-review workflows never modify files. They only create issues or PR comments.
- **Dry-run support.** The improvement-pr-bot workflow accepts a `dry_run` input for safe previewing.

### Disabling or adjusting automation

| Goal | Action |
|---|---|
| Disable all scheduled runs | Remove or comment out `schedule:` blocks in the relevant workflow YAML |
| Raise/lower issue creation threshold | Edit the `THRESHOLD` variable in `continuous-audit.yml` |
| Skip a backlog item | Set `enabled: false` in `.github/improvement-backlog.yml` |
| Add a new improvement task | Add an entry to `.github/improvement-backlog.yml` following the schema at the top of that file |
| Disable PR bot entirely | Set `enabled: false` for all entries or remove the `improvement-pr-bot.yml` workflow |

### Backlog

The improvement PR bot reads from [`.github/improvement-backlog.yml`](./.github/improvement-backlog.yml). Each entry specifies:

- `priority` — integer (lower = higher priority)
- `safe` — `true` if the bot can apply the change automatically; `false` = instruction-only PR
- `enabled` — `true` to include in rotation
- `tasks` — concrete steps for the PR checklist

See the file for the full schema and sample entries.

---

## Further setup documentation

See [`docs/setup.md`](./docs/setup.md) for:
- Full JackHammer repo GitHub settings
- GitHub settings for JackHammer and an optional configured serviced repository
- Validation steps

See [`docs/INDUSTRY_STANDARDS_BRAIN.md`](./docs/INDUSTRY_STANDARDS_BRAIN.md) for:
- Industry standards used by queue scoring
- How candidate Copilot commands are ranked and rebalanced
- Backend-first and frontend-scale sequencing strategy

See [`docs/CHATGPT_HANDOFF_BRAIN.md`](./docs/CHATGPT_HANDOFF_BRAIN.md) for:
- How raw ChatGPT/Copilot/terminal handoff input is converted into one canonical Copilot command
- How exclusions, validation steps, and merge/sync instructions are preserved
- README-only docs PR handoff examples

See [`docs/FEEDBACK_LOOP_QUEUE.md`](./docs/FEEDBACK_LOOP_QUEUE.md) for:
- The continuous context exchange loop between ChatGPT/OpenAI and Copilot coding agent
- Active-work-first queue behavior and continuation policy
- Prompt contract expectations for concise logs and paste-ready commands
