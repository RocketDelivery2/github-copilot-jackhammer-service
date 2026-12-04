# Auto-approve and auto-merge policy

## Scope

This repository uses four workflows for low-risk PR automation:

1. `.github/workflows/auto-merge.yml`
2. `.github/workflows/safe-automerge.yml`
3. `.github/workflows/dependabot-auto-approve.yml`
4. `.github/workflows/dependabot-auto-merge.yml`

The two general automation workflows are `auto-merge.yml` and `safe-automerge.yml`.
The two Dependabot workflows handle Dependabot separately.

Automation is deterministic and fail-closed. If any required gate fails, no new approval or auto-merge arming occurs.

## Trigger model

### `auto-merge.yml`

- `pull_request` on `main` for: `opened`, `synchronize`, `reopened`, `ready_for_review`, `labeled`, `unlabeled`
- `create` for branch creation (opens a draft PR to `main` when one does not already exist). Branches named `jh-agent-report-*` are excluded from draft creation. GitHub Actions compares that ref and evaluates `startsWith` without regard to case, so `MAIN` and `JH-agent-report-*` are excluded too.

The `approve-and-merge` job also unconditionally blocks `jh-agent-report-*` head branches, compared without regard to case, before approval or auto-merge decisions. This applies regardless of draft/readiness state or labels. The report-branch rule is independent of the ordinary eligibility gates; non-report branches continue through those gates unchanged.

### `safe-automerge.yml`

- `pull_request_target` on `main` for: `opened`, `synchronize`, `reopened`, `ready_for_review`, `labeled`, `unlabeled`
- `workflow_dispatch` with a required `pr_number` input

For both triggers, the workflow resolves the PR number and fetches that PR's metadata before evaluating the head branch. A `jh-agent-report-*` head, compared without regard to case, unconditionally blocks auto-merge arming, independent of labels or readiness. The workflow suppresses its automatic blocked-PR comment for these report branches as well.

**Default-branch activation:** GitHub runs a `pull_request_target` workflow file from the base repository's default branch, not from the pull request's head. Therefore a passing test or CI run on PR #317 does not activate the revised `safe-automerge.yml`; that version must first reach `main`. See [GitHub's `pull_request_target` security guidance](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target).

**Actions event policy:** GitHub documents that, beginning December 2, 2026, affected public repositories block `pull_request_target` by default unless an applicable Actions event policy explicitly permits it. This event policy is separate from workflow YAML and the setting that merely enables Actions or allowlists action dependencies. As checked on December 4, 2026, the repository Actions policies API returned zero repository-scoped policies; this does not establish whether any higher-level policy applies or whether `pull_request_target` is effectively permitted. Verify the effective policy in GitHub Actions policy settings/insights before relying on this workflow; do not assume the event is allowed. See [About Actions policies](https://docs.github.com/en/actions/concepts/about-actions-policies) and [GitHub's event-policy guidance](https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution).

The policy regression tests inspect workflow conditions and gate ordering. A successful static policy test or PR CI run does not demonstrate that GitHub permitted the event or executed the updated `pull_request_target` workflow. Runtime execution must be verified separately after the workflow version is active on the default branch and the effective event policy permits it.

### Dependabot workflows

- `pull_request_target` for: `opened`, `synchronize`, `reopened`, `labeled`, `unlabeled`, `ready_for_review`

## Deny labels

`auto-merge.yml` and both Dependabot workflows hard-block when any of these labels are present:

- `security`
- `breaking-change`
- `do-not-merge`
- `no-auto-merge`

`safe-automerge.yml` explicitly blocks `security`, `breaking-change`, and `do-not-merge`. Its `jh-agent-report-*` exclusion is separate from labels and cannot be overridden by an opt-in label.

## Safety gates

### `auto-merge.yml` gates (all must pass)

| Gate | Requirement |
|---|---|
| Repository match | Workflow must execute in `RocketDelivery2/github-copilot-jackhammer-service` |
| Open/ready state | PR must be `OPEN` and not draft |
| Base branch scope | Base branch must be `main` |
| Head branch scope | Head branch must match one of: `dependabot/*`, `automation/*`, `autofix/*`, `chore/*`, `docs/*` |
| Actor and trust | PR author must be `dependabot[bot]`, or actor/author must be trusted (`OWNER`, `MEMBER`, `COLLABORATOR`) with actor in trusted set (`github-actions[bot]`, `dependabot[bot]`, `renovate[bot]`) or actor equal to PR author |
| Low-risk signal | PR must include one of `auto-merge`, `low-risk`, `dependencies`, `chore`, `documentation` labels, or be authored by `dependabot[bot]` |
| Deny labels | None of the deny labels may be present |

If gates pass, the workflow performs idempotent actions:

- approve only when `github-actions[bot]` has not already approved
- arm auto-merge only when auto-merge is not already armed

### Dependabot workflows gates (all must pass)

Both dependabot workflows require:

| Gate | Requirement |
|---|---|
| Repository match | Workflow must execute in `RocketDelivery2/github-copilot-jackhammer-service` |
| Open/ready state | PR must be `OPEN` and not draft |
| Actor check | PR author must be `dependabot[bot]` |
| Branch scope | Head branch must match `dependabot/*` |
| Deny labels | None of the deny labels may be present |

Idempotency behavior:

- `dependabot-auto-approve.yml`: no-op when `github-actions[bot]` approval already exists
- `dependabot-auto-merge.yml`: no-op when auto-merge is already armed

## Audit output

Every run writes an explicit policy table to `GITHUB_STEP_SUMMARY` including:

- each gate name
- PASS/BLOCKED result
- deterministic reason text
- final decision (`ALLOW`, `BLOCK`, or `NOOP`)
- idempotency note explaining skipped duplicate operations when applicable

| Scenario | Before (unsafe) | After (hardened) |
|----------|-----------------|-----------------|
| New branch pushed | Opens non-draft PR, arms merge immediately | Opens **draft** PR; no merge armed |
| Human PR with `auto-merge` label | Auto-approves + arms squash merge | Gate 1 blocks; merge NOT armed |
| Bot PR without `auto-merge` label | Arms merge | Gate 2 blocks; merge NOT armed |
| Bot PR with `auto-merge` label, not draft | Arms merge | All gates evaluated; arms only if checks/reviews are green |
| Draft bot PR with `auto-merge` label | Arms merge | Gate 3 blocks; merge NOT armed |
| PR with `security` label | Arms merge | Gate 4 blocks; merge NOT armed |
| Dependabot PR | Arms merge via separate workflow | Handled by `dependabot-auto-approve.yml` + `dependabot-auto-merge.yml` |
| Gate decision visibility | None | Written to step summary on every evaluation |

## Operational notes

- Workflow automation does not bypass branch protection, required checks, required reviews, or repository/org policy.
- Emergency disable remains available with GitHub Actions workflow disable.

The following bot actors are supported by the policy:

- `dependabot[bot]` (via the dedicated Dependabot workflow)
- Any other approved bot account that carries the `auto-merge` label

Human users are never eligible for auto-merge.

## Strongly Recommended: Add Branch Protection

This workflow does not substitute for branch protection. Without it, a passing workflow can still produce an unreviewed merge. Recommended settings for `main`:

- Require at least 1 approving review
- Require status checks: `test-and-build`, `CodeQL`
- Restrict force pushes and deletions

To apply via CLI (requires admin permission):

```bash
gh api repos/RocketDelivery2/github-copilot-jackhammer-service/branches/main/protection \
  --method PUT \
  --field required_status_checks='{"strict":true,"contexts":["test-and-build"]}' \
  --field enforce_admins=false \
  --field required_pull_request_reviews='{"required_approving_review_count":1}' \
  --field restrictions=null
```
