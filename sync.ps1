[CmdletBinding()]
param([switch]$Profile)

$ErrorActionPreference = 'Stop'

$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $node) {
    throw 'Install Node.js 22.15 or later and put node on PATH.'
}
$arguments = @((Join-Path $PSScriptRoot 'sync.mjs'))
if ($Profile) { $arguments += '--profile' }
& $node.Source @arguments
exit $LASTEXITCODE
