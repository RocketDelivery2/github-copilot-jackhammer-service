# Agent report publisher contract

## Publication flow and authorization boundary

The production `report:publish` command is bound in code to the canonical HTTPS
destination `RocketDelivery2/github-copilot-jackhammer-service` and numeric
repository ID `1236481916`. Before it reads the selected report, it requires a
trusted Git installation and the configured operating-system principal, then
checks the repository ID and full name using direct HTTPS with certificate
verification and no redirect following. The report `REPOSITORY` value must also
match the fixed destination.

The CLI argument, report `AGENT` field, terminal, and task ID are claims and
review data. The OS account check is the only application-level caller identity
signal. A TTY check means only that the process has interactive streams; a
pseudo-terminal can satisfy it. The confirmation text is an exact-content
acknowledgement, not a password or authentication factor. Repository identity
is checked before reading the report and again after the operator review.

The trust configuration has a fixed path and is never selected through an
environment variable or command-line option:

- Windows: `C:\ProgramData\JackhammerCommander\report-publisher-trust.json`
- Linux: `/etc/jackhammer/report-publisher-trust.json`

The strict version-1 JSON configuration pins the operator principal, absolute
Git executable and SHA-256, Git executable helper directory, HTTPS remote
helper and SHA-256, one named `git-credential-<name>` helper and SHA-256, shell
executable and SHA-256, TLS backend, and process-tree termination utility and
SHA-256 (`taskkill.exe` on Windows or `setsid` on Linux). OpenSSL configurations
also pin a CA bundle by SHA-256; Windows may use Schannel. Credentials are
retrieved by the configured credential helper from its OS-protected store. The
configuration contains paths and hashes only, never tokens.

The exact version-1 keys are `schemaVersion`, `gitExecutable`, `gitSha256`,
`execPath`, `httpsHelper`, `httpsHelperSha256`, `credentialHelper`,
`credentialHelperSha256`, `shellExecutable`, `shellSha256`, and `tlsBackend`.
Windows additionally requires `operatorPrincipal`, `taskkillExecutable`, and
`taskkillSha256`. Linux requires `operatorUid`, `sessionLauncher`, and
`sessionLauncherSha256`. `tlsBackend: "openssl"` requires `caBundle` and
`caBundleSha256`; `tlsBackend: "schannel"` uses the Windows certificate store.
Unknown keys are rejected. The configured HTTPS helper must be the
`git-remote-https` executable inside `execPath`; the credential helper must be
named `git-credential-<name>`.

Linux rejects a trust file or immediate parent directory not owned by root or
writable by group/other. The application does not verify Windows ACLs. A Windows
administrator must restrict the trust file, its parent, the Git installation,
helper directories, credential store, and publisher installation to the
operator account and administrators. Those ACLs must be captured and reviewed
before publication is enabled. The same condition applies to Linux Git and
helper directories: their recursive ownership and write protections are
deployment prerequisites, not verified by this application. Node's portable
filesystem APIs also do not establish that every Windows reparse-point form is
absent from the executable's ancestor directories.

For supervised use, the publisher must run under a dedicated operator OS
principal. Unattended agents must run under different principals and must not
be able to read the trust configuration, execute as the operator, invoke the
operator's credential helper, or access its credential store. If agents and the
operator share one OS principal, this publisher cannot distinguish them; do not
use it. This repository does not establish those host identities or ACLs.
Unattended autonomous publication remains prohibited and unqualified.

## Captured content and approval

The selected file is opened once as a regular file and read once, with a
256-KiB input bound. The bytes must decode as strict UTF-8 and pass the existing
report schema and sanitization rules. CRLF and CR are normalized to LF and the
captured payload is given exactly one terminal LF before SHA-256 is calculated.
The digest and byte count are over the exact UTF-8 bytes that the Git object
writer uses.

Before prompting, the publisher records the exact observed main and report
branch SHAs (or confirmed branch absence), fetches that state, and rechecks both
refs. The review text shows the selected path, destination and numeric ID,
claimed agent, task ID, UTC, revision status, normalized byte count, full
SHA-256, main SHA, report-branch name and expected SHA, plus the captured report
as escaped text. Terminal controls and bidi controls are escaped. The expected
confirmation includes the repository ID, agent, task, UTC, complete payload
digest, observed main SHA, and report-branch SHA or `ABSENT`. A reused task ID
requires the distinct `PUBLISH-REVISION` confirmation. A revision is permitted
only with a different archive UTC; an existing archive identity remains
immutable and is rejected.

After confirmation, repository identity is checked again, then the file's
metadata identity is checked without reading its contents. The captured bytes
are not reread. Immediately before
push, the publisher rechecks the observed main and report branch state and uses
an expected-state lease for the report branch. Both committed report blobs are
read back and compared byte-for-byte with the approved payload. The final main
check cannot be atomic with a report-branch push: if main moves in that last
window and publication succeeds, the result includes the original and current
main SHAs and sets `reconciliationRequired`; the publisher never writes main or
tries a compensating update.

## Git execution and transport

The production CLI does not use Git found through `PATH`, the caller's `origin`,
an arbitrary remote argument, or Git's reported version as executable identity.
The fixed trust file supplies absolute paths and expected SHA-256 identities;
the publisher verifies the Git image, HTTPS helper, credential helper, shell,
and TLS bundle before it reads report content and before each Git invocation.
Git runs with a constructed environment: inherited `GIT_*`, askpass, proxy,
home, and path values are discarded; system config is disabled; the global
config points to an empty file in scratch; and only the isolated publisher
index variable is passed through.

The temporary bare repository is created by the publisher and receives only
the fixed canonical remote. Per-command overrides require certificate
verification, prohibit redirects and proxies, clear arbitrary HTTP headers,
disable mirroring/tag/submodule pushes, disable all protocols except HTTPS, and
select the configured credential helper and TLS backend. The Git executable,
helper binaries, their dependent libraries, installation directories, CA
bundle, and trust file must remain protected from modification by the operator's
OS policy. Hash checking has a check-to-exec race if an administrator or other
writer can replace a file concurrently; application code cannot compensate for
writable installation directories.

The production path has no credential argument or environment-variable token
input. Git and helper output is sanitized before it is returned. Local bare
repository tests inject a Git runner directly into the internal core; that
dependency-injection seam is not exposed by the production CLI and is not an
authorization boundary for arbitrary code running as the operator.

## Git-object safety and recovery

Publication uses Git objects and an isolated index in a temporary bare
repository. It never checks out report-branch content. Unsafe tree path
components, non-directory ancestors, symlinks, executable files, malformed
entries, and existing archive identities are rejected. The candidate commit
must change exactly the expected `latest.md` and one archive file, each a
regular `100644` blob. Both blobs must equal the operator-approved bytes.

Remote absence is accepted only after a successful `ls-remote` response that
proves the branch is absent. Fetch and remote state errors fail closed. The
report branch is updated with a lease pinned to its exact expected SHA or
expected absence. A failed push is read back once: an exact observed candidate
head confirms an accepted push; otherwise the result is ambiguous and must be
reconciled by an operator. The publisher never retries a push automatically.

Archive identity is `(agent, UTC, TASK_ID)`. A second publication with the same
identity is rejected. Revisions with a reused task ID need an explicit approval
bound to the observed branch state and a different UTC; older archive paths are
not overwritten. This is reachable Git history, not durable replay prevention:
an external force update that removes history can remove the evidence. A report
revision does not authorize repeated Commander decisions, does not modify
Commander Monitor state, and is not exactly-once execution across systems.

## Process bounds and remaining qualification

Every Git subprocess has a 20-second timeout and an 8-MiB output bound. Linux
uses the configured `setsid` executable to create a process group and sends a
group kill after timeout/output overflow. Windows invokes the configured
`taskkill /T /F` after Node reports a timeout. Failure to confirm termination is
reported and blocks further publication. The implementation does not establish
a single hard wall-clock deadline for the whole review/publish operation. The
Windows `spawnSync` timeout plus post-return `taskkill` path does not prove that
every descendant was stopped before the timeout returned; a Windows Job Object
or an independently qualified launcher would be needed for that guarantee.
Treat Windows process-tree termination as a remaining qualification item.

PowerShell 5.1 is not part of this TypeScript publisher path; no PowerShell
scripts were added or changed. Windows validation must still run under the
supported Node version and should verify Git-for-Windows paths, helper hashes,
Schannel, credential-manager behavior, ACLs, and process-tree handling.

## COR-311-001 through COR-311-011 evidence status

| Requirement | Implementation evidence | Qualification status |
| --- | --- | --- |
| COR-311-001 filesystem containment | Object/index-only writes; exact tree/path/mode checks; outside-sentinel tests | Offline tests required on both OS families |
| COR-311-002 destination identity | Fixed repository URL and numeric API identity; report repository field validation | Host API response is read-only; no production write performed |
| COR-311-003 remote state | Confirmed absence, exact snapshots, leases, no retry, one readback | Fault-injection tests cover state changes and ambiguous accepted push |
| COR-311-004 revisions | Same task requires explicit distinct revision approval; archive identity immutable | No Commander replay or exactly-once claim |
| COR-311-005 updated base | Existing branch is based on current main; exact candidate CI still required | Fresh CI result not yet available |
| COR-311-006 agent identity | OS principal is checked independently of CLI/report/env; Git branch remains app-level | Dedicated account, ACL, credential isolation evidence is external and not yet established |
| COR-311-007 exact content approval | One captured payload; normalized SHA; escaped review; confirmation binds identity and observed refs; blob equality | Deterministic entrypoint tests cover rejection cases |
| COR-311-008 operator boundary | Fixed OS-principal trust binding; no TTY-as-auth claim | Deployment boundary remains blocked until host separation and ACL evidence is reviewed |
| COR-311-009 trusted Git | Absolute SHA-pinned binaries; sanitized environment; fixed HTTPS transport controls | Ancestor-directory ACLs and Windows reparse semantics remain deployment assumptions |
| COR-311-010 process bounds | Per-command timeout/output cap; Linux process-group kill; Windows `taskkill` attempt | No whole-operation hard deadline; Windows descendant termination not proven |
| COR-311-011 main freshness | Snapshot checks at review and pre-push; post-push current-main evidence | Final check/push race is reported as reconciliation required |

This document does not authorize publication, PR approval, merge, auto-merge,
or unattended operation. The application cannot establish host ACLs, operator
separation, or GitHub-side credential branch restrictions by itself.
