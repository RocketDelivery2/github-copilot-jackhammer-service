# Installation and qualification overview

## Current prerequisites

The offline Commander application targets Node.js 22 or later. Historical Windows tooling targets Windows PowerShell 5.1. Native Windows qualification requires a separately approved disposable x64 environment and independently verified compiler/runtime.

## Safe evaluation

1. Review the public source snapshot in draft PR #324 and its publication notes. It is not the original installable release.
2. Obtain the immutable application archive through the approved private handoff distribution and verify its SHA-256 against the release inventory.
3. Extract into a new isolated location. Review the included installation documentation and prerequisites before executing any installer.
4. Use only the documented offline mock demonstration. Do not provide real credentials, activate external provider adapters, modify repositories or deploy production services.
5. Preserve actual outputs and report failures accurately.

## Qualification status

The B28 native candidate has not completed Windows compilation or runtime acceptance. The corresponding qualification launcher requires independent review. The older launcher is not a substitute for the matching qualification contract. Production security acceptance and authorization remain separate gates.

This page is an overview, not an executable installation script or a declaration that production is ready. Use the reviewed package-specific instructions for exact commands.
