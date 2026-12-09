# Issue #297 Q1 admission decision record

**Status:** offline design and mock tests only. Not a live-publish authorization.
**Agent:** Grok
**Task:** JH-R018 follow-on, Issue #297 admission contract
**Runtime:** not wired. `src/index.ts` does not import this module. There is no Octokit adapter.

## Verified refs before edits

Observed from GitHub before this branch was created. All matched the pinned snapshot, so work continued.

| Ref | Observed SHA | State |
|---|---|---|
| `main` | `cb97f9330c4a370630460a6191822fdadb14bc58` | protected branch head |
| PR #294 head | `83dd66ad9eafce7b199eeff70e901d5381c4211e` | open, draft, unmerged |
| PR #294 base | `cb97f9330c4a370630460a6191822fdadb14bc58` | |
| PR #296 head | `2f1b4ba3070306f661c0b1aea9acd0f8f2591c37` | open, draft, unmerged |
| PR #296 base | `cb97f9330c4a370630460a6191822fdadb14bc58` | |
| PR #310 head | `f1c862a99e00eb64d2147355f1cf312be3f13bb0` | open, draft, unmerged |
| PR #310 base | `cb97f9330c4a370630460a6191822fdadb14bc58` | |
| PR #311 head | `2c048369438036b47dfe0f457de7171ce32f7ace` | open, draft, unmerged |
| PR #311 base | `cb97f9330c4a370630460a6191822fdadb14bc58` | |

This branch starts at `cb97f9330c4a370630460a6191822fdadb14bc58`. It does not edit PR #311. Its files do not overlap `src/reporting/**`, `package.json`, or `.github/workflows/test-and-build.yml`.

The commit that adds this file cannot name its own SHA. The draft PR and the commander handoff name the exact head.

## What this slice decides

`admitOffline` is a pure decision function over injected ports. `mock_publish` runs only when a caller sets `allowMockPublish: true`. The default path used by tests for a safe pass is `dry_run`, which performs no reservation write and no create. Nothing in the service calls either path.

One approval artifact authorizes one task. A call with any other task count returns `BATCH_DENIED` and does not touch the lock, history, or create port.

The v1 fingerprint is the SHA-256 hex digest of this UTF-8 preimage, LF between fields, no trailing newline. `copilot_prompt` is copied exactly and may contain newlines. Title is trim plus lowercase. Target paths are sorted, then JSON-encoded. Acceptance criteria keep their order.

```
v1
repositoryId=<id>
sourceCommitSha=<40 lowercase hex>
title=<trim+lower>
target_files=<JSON array>
acceptance_criteria=<JSON array>
copilot_prompt=<exact string>
```

Golden vector from the tests, 263 bytes, digest `9b168a172d2518f990c1bf953b22e1805911dc0623a3c3f1f2a9ab9d74ac50f2`:

```
v1
repositoryId=1236481916
sourceCommitSha=cb97f9330c4a370630460a6191822fdadb14bc58
title=bind admission fingerprint
target_files=["src/a.ts","src/b.ts"]
acceptance_criteria=["Rejects replay.","Binds the repository snapshot."]
copilot_prompt=Publish nothing live.
```

`summary`, `test_plan`, `priority`, and `type` are outside v1. Adding them later is a new fingerprint version, not a silent change.

Repository id and snapshot SHA are inside the preimage and must also equal the approval fields. A mismatch returns `BINDING_MISMATCH` before any lock, list, reservation, or create. The approver id string must equal the expected operator id. That is an attribution check, not a GitHub-signed user proof.

History reads use `creatorLogin`, 1-based `page`, and `perPage: 100`. The query type has no `since` field. GitHub's `since` parameter filters `updated_at`, so it cannot prove a complete created-issue scan. If `hasNext` is still true when the page budget is spent, the result is `RECONCILE_INCOMPLETE` and create is not called. Publisher markers that are duplicated or incomplete return `RECONCILE_AMBIGUOUS`. A publisher issue is `ALREADY_PUBLISHED` only when its repository, snapshot, fingerprint, and nonce all match the approval. Fingerprint and nonce are the task identity. When both differ, the historical issue is unrelated even if the repository id or the snapshot SHA matches, and a later task in that repository can still be admitted. If either the fingerprint or the nonce matches and any of the four fields differ, the result is `BINDING_CONFLICT` and create is not called. That includes the same nonce with a different fingerprint, the same fingerprint with a different nonce, and either identity with a different snapshot or repository. Two publisher issues that fully match the same approval return `APPROVAL_FORKED`. Issues by other creators are ignored, so a planted body cannot suppress the scan.

A create response is stored as `published` only after the post-create scan is complete and is either clear or a full match. An incomplete or ambiguous post-create scan stores `ambiguous` and returns `MANUAL_RESOLUTION_REQUIRED`. A later call sees that hold and does not create again.

A nonce is inserted as `reserved` before create. A second call does not create again:

| Reservation state | Later result | Create called again |
|---|---|---|
| `published` | `ALREADY_PUBLISHED` | no |
| `definite_failure` | `DEFINITE_CREATE_FAILURE` | no |
| `reserved`, `ambiguous`, `manual_hold` | `MANUAL_RESOLUTION_REQUIRED` | no |
| same nonce, different fingerprint in the reservation store | `APPROVAL_REPLAY` | no |

A history marker with that same split is not a reservation hit. It returns `BINDING_CONFLICT` before a reservation is written.

Definite create failure is only HTTP 400, 401, 403, 404, or 422. A 500, a timeout, or a thrown create becomes `ambiguous`. `resolveReservationManually` records `found_issue` or `confirmed_absent` as `manual_hold` and has no create port. The hold still blocks a later admit.

A same-host memory lock returns `LOCK_UNAVAILABLE` before history and create. Two hosts with two locks and two reservation stores can both create. A later scan of the shared visible history returns `APPROVAL_FORKED`. One shared reservation store stops the second host before its create. That contrast is the comparison below. It is not a selected policy.

## Coordination comparison

Neither proposal is approved policy. `compareCoordinationProposals().q2LiveIssueCreationAuthorized` is `false`.

| | Lock plus GitHub history | Durable reservation |
|---|---|---|
| Approved policy | no | no |
| Same host | local lock can serialize one process | reservation written before create stops a second create in that store |
| Other hosts | not excluded | excluded only when every publisher shares one atomic store |
| Lost create response | does not prove whether the issue exists | records ambiguity; still does not prove the GitHub result |
| Nonce replay | visible publisher markers can show a prior issue | only hosts that read the same store see the hold |
| After a double create | later scan can return `APPROVAL_FORKED` | a shared store prevents the second create; a private store does not |

GitHub `POST /repos/{owner}/{repo}/issues` has no idempotency key. A fork result is detection. It is not exactly-once delivery, and this slice does not close, delete, or edit either issue.

## Q2 staging assumptions

These are assumptions a human can reject. They are not permission to create issues.

- One designated host. A second host is out of scope for any staging write.
- A person reviews each admission. Unattended publication stays off.
- The service stays on its existing dry-run default. This module stays unwired.
- Staging credentials, if later used, are read-only until a separate human authorization covers a specific publisher design.
- Label checks stay read-only. A missing label denies admission. This slice does not create labels.
- Reconciliation, when a live read-only adapter exists, paginates publisher-authored issues without `since` and fails closed on a remaining page.
- The operator approval file, its path outside the clone, and its raw-byte SHA-256 are not implemented here. Q2 still needs that check before any live create is even reconsidered.
- Required human values that this slice does not invent: GitHub repository id, publisher login, approver user id, page budget, approval file path, and approval digest.
- No Copilot assignment and no issue comment in this slice.

## Unresolved human policy choices

1. Which coordination design is allowed to proceed, if either. This record does not choose.
2. Whether a definite 422 consumes the nonce forever. This mock consumes it and will not retry.
3. Whether a human `confirmed_absent` may be followed by a new approval, or by releasing the same nonce. This mock does neither. It only records `manual_hold`.
4. Whether v1 must also bind summary, test plan, priority, and type.
5. The numeric page budget for a repository of this size.
6. Whether a non-publisher body that copies admission markers should fail closed instead of being ignored.
7. Whether the approver binding must be a signed GitHub identity rather than an expected user-id string.
8. Whether any Q2 job may create a real issue. This record's answer for the current code is no.

## Q3 and Q4

Shared multi-host or unattended publication needs all of the following, and none of them are authorized here:

- One atomic reservation store visible to every publisher, with a fence so a disconnected host cannot keep creating.
- Publisher-authored marker reconciliation after create, without treating a fork as success.
- A reviewed answer for lost responses. Blind retry is not that answer.
- Independent provenance and merge policy. PR #296 and PR #294 are separate drafts and are not settled by this branch.
- No claim that a per-host file lock plus GitHub history is exactly-once.

## Mock results observed in this run

Reviewed head before the identity-scope correction: `09b27210759f1d4ceb5d498dc46b6fbe4c06f8f0`. Main was still `cb97f9330c4a370630460a6191822fdadb14bc58`.

Commands, in order, after treating a shared repository or snapshot as unrelated unless the fingerprint or nonce also matches:

- `node --import tsx --test src/task-admission/admit.test.ts` — 27 passed, 0 failed
- `npm run build` — exit 0
- `npm run lint` — exit 0 (`tsc -p tsconfig.json --noEmit`)
- `npm test` — 553 passed, 0 failed, 0 skipped

The admission file contributes 27 tests. The two added for this correction cover a complete publisher history that already contains an unrelated task in the same repository and snapshot, and a matching nonce or fingerprint whose repository marker differs. The earlier partial-identity, different-snapshot, post-create hold, and multi-host fork tests remain.

No GitHub issue was created. PR #311 was not edited. The tests call in-memory ports only. The exact head that contains this correction is named in the draft PR after the commit.

## Remaining risks

- The memory lock is not `flock` and it is not a Windows lock. It only models same-process exclusion.
- The history port is not GitHub. Pagination tests do not prove live `Link` header behavior.
- Approval-file digest, path confinement, and symlink checks are specified as future Q2 preconditions and are not code in this branch.
- Ignoring non-publisher markers avoids a planted denial. It also means a forged body cannot be distinguished from an absent publisher issue.
- Production `src/github.ts` still creates issues through the existing path. This branch does not change that path, so it does not by itself close Issue #297.
