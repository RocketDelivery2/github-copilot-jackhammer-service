# Agent report publisher contract

The production `report:publish` command is bound to the public GitHub repository
`RocketDelivery2/github-copilot-jackhammer-service` and repository ID `1236481916`.
Before reading the report file, it requires the caller's effective `origin` fetch
and push URLs to resolve to the same canonical HTTPS GitHub URL and verifies the
repository ID and full name through GitHub's repository metadata API. The report's
`REPOSITORY` field must match that destination.

Publication uses Git objects and an isolated index in a temporary bare repository.
It does not check out report-branch content. It refuses unsafe path components,
symlink or executable entries at publication paths, and any archive identity that
already exists in the current tree or reachable report history. The created commit
is checked to contain only the agent's `latest.md` and one regular-file archive
entry. Remote state is read before fetch and checked again before a conditional
push. A failed or ambiguous push is not retried automatically. The publisher
isolates Git repository/index/trace environment overrides, disables hooks in its
temporary repository, and verifies effective fetch and push URLs; Git config files
remain in effect and are included in that destination check.

## Revision and replay semantics

The current publisher uses `(agent, UTC timestamp, TASK_ID)` as the archive
identity. A second publication using the same identity is rejected if that path
exists in the current tree or reachable report history, whether its contents
match or conflict. A report with the same `TASK_ID` and a different UTC timestamp
is an explicitly distinct revision. It may append a new archive and replace
`latest.md`, while prior history entries remain unchanged.

The proposed policy is to permit such a revision only when an operator explicitly
controls the revision request. This PR does not implement an approval envelope or
cross-system admission mechanism. Until a separate operator-controlled mechanism
exists, a different UTC timestamp is technically accepted by the publisher and
must receive independent human review. The publisher cannot detect history that
was made unreachable by an external force update or branch rewrite.

A revision records report history only. It does not grant execution authority,
authorize a repeated Commander decision, or provide exactly-once execution across
GitHub and the Commander monitor. Operators must treat repeated task IDs as
revisions requiring their own review. This identity check is not replay protection
for Commander decisions and is not an exactly-once guarantee.

The production command does not accept an arbitrary `--remote`. The internal
Git-object publication core accepts local bare repositories for offline tests;
that test seam is not exposed through the production CLI.
