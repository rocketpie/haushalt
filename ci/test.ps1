#Requires -Version 5.1
<#
.SYNOPSIS
    Runs the Node test suite.

.DESCRIPTION
    The SQLite compatibility test reads ci/test.sqlite when it exists. The file
    is copied read-only into a temporary directory, so a developer can drop a
    production snapshot there without risking the original. Without the file the
    test falls back to test/fixtures/v3.sql.

    ci/build.ps1 calls this script before preparing the source unless -SkipTests
    is used. This script never builds or packs.

.PARAMETER SkipNpmInstall
    Skip npm ci even when node_modules is missing. Useful for offline runs.

.EXAMPLE
    ./ci/test.ps1
#>
[CmdletBinding()]
param(
    [switch]$SkipNpmInstall
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Root = Split-Path -Parent $PSScriptRoot
Push-Location $Root
try {
    if (-not (Test-Path -LiteralPath (Join-Path $Root 'node_modules')) -and -not $SkipNpmInstall) {
        Write-Host 'installing dependencies'
        & npm ci
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed (exit $LASTEXITCODE)" }
    }

    Write-Host 'running tests'
    & npm test
    if ($LASTEXITCODE -ne 0) { throw "npm test failed (exit $LASTEXITCODE)" }
} finally {
    Pop-Location
}
