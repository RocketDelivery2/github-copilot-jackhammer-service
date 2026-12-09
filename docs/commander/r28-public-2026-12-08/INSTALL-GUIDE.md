# Installation and inspection guide — public engineering preview

This documentation and the companion engineering reference ZIP are not installers. They do not contain the unreleased r28 implementation or its internal test environment.

1. Download the public edition and its published SHA-256 checksum from the repository once publication is approved.
2. In Windows PowerShell 5.1, use `Get-FileHash -LiteralPath <downloaded-file> -Algorithm SHA256` (replace the placeholder with the actual quoted path). Compare the full digest to the published value before extracting into a new folder.
3. Extract only into a new, empty directory. Read README.md and STATUS-AND-ROADMAP.md. Verify each file against the included SHA256SUMS.txt.
4. For existing public service source, visit https://github.com/RocketDelivery2/github-copilot-jackhammer-service/tree/cbd6b4cecf5fba3b9cea2d469ea985223e222fc6. This is the inspected public baseline, not a published r28 candidate. Read its repository-specific documentation before considering a build.
5. For authorized development, use a disposable isolated lab and synthetic data. The historical public repository uses a Node.js/TypeScript toolchain; separate offline Commander artifacts have used Node.js 22, Python 3, Git and .NET 8. Exact prerequisites depend on the selected artifact and host.

Do not launch production services, deploy, change existing installations, run historical privileged setup commands, configure real provider credentials or invoke external agent operations as part of this guide. The public packages are reference-only; no fresh runtime installation qualification is claimed.
