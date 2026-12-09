#Requires -Version 5.1
<#
.SYNOPSIS
    Runs the test suite, optionally followed by a build.

.DESCRIPTION
    The SQLite compatibility test reads ci/test.sqlite when it exists. The file
    is copied read-only into a temporary directory, so a developer can drop a
    production snapshot there without risking the original. Without the file the
    test falls back to test/fixtures/v3.sql.

    Build artifacts are written to .build/ by ci/build.ps1.

.PARAMETER Build
    Run ci/build.ps1 after a successful test run.

.PARAMETER SkipNpmInstall
    Skip npm ci even when node_modules is missing. Useful for offline runs.

.EXAMPLE
    ./ci/test.ps1

.EXAMPLE
    ./ci/test.ps1 -Build
#>
[CmdletBinding()]
param(
    [switch]$Build,
    [switch]$SkipNpmInstall,
    [string]$Platform = 'linux/amd64',
    [switch]$NoCache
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

    if ($Build) {
        & (Join-Path $PSScriptRoot 'build.ps1') -Platform $Platform -NoCache:$NoCache
        if ($LASTEXITCODE -ne 0) { throw "build failed (exit $LASTEXITCODE)" }
    }
} finally {
    Pop-Location
}
