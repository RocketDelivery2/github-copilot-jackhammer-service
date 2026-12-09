# User and engineering manual

## Purpose
Jackhammer is not a new AI model. It is software intended to coordinate an AI-assisted engineering team. Instead of trusting an assistant's assertion that a change works, the workflow identifies a candidate, records evidence, verifies it and requires separate approval for sensitive operations.

## Roles
The project owner determines goals and authority. The Commander coordinates architecture and integration. Implementation and independent review are separate responsibilities. QA verifies the exact candidate and records incomplete or failed attempts as well as successes. External AI roles are intended integrations, not evidence of live dispatch or approval.

## Working with candidates
Keep released artifacts immutable. Record the exact source version, expected scope and verification results. Do not transfer test results to modified source. Check source fingerprints and keep candidate and release records separate. Reject incomplete evidence, duplicate results and uncertain outcomes. When an operation is ambiguous, stop for authorized reconciliation rather than repeating it blindly.

## Current safe use
Read the public documentation, inspect the public repository, and compare qualification tracks. The newer offline candidates are not included in this public edition. No supported production installation or provider activation is provided here. Do not supply real credentials for a demonstration.

## Troubleshooting
A digest mismatch means the bytes differ from the expected artifact. Obtain the correct artifact before continuing. An interrupted test is not a passing test. A missing prerequisite blocks qualification. An incomplete candidate is not a release. Report defects through normal project review channels without publishing secrets, private logs or security-sensitive reproduction details.
