# Explicitly sealed in this release. Controlled alternate-user JobRunner launch is exercised by Test-Deployment.ps1.
# Future production startup requires a separately reviewed activation release; never edit this seal.
[CmdletBinding()]
param([ValidateSet('commander','copilot')][string]$Role)
throw 'LIVE_EXECUTION_DISABLED_V070: no production broker may start in this release.'
