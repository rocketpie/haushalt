#Requires -Version 5.1
<#
.SYNOPSIS
    Runs the tests and prepares the source for ci/pack.ps1.

.DESCRIPTION
    This script belongs in the dev container, which has npm but no docker or
    deploy key. It does not build or pack the image.

    It writes:

      .build/prepared-version.txt   version validated for the next pack
      .build/seed.txt               seed SQL hash, only when prepared
      src/seed.sql                  generated seed, only when prepared

    ci/pack.ps1 on the host requires these files. A new build also removes the
    previous packed archive, so a build always leads to a new pack even when
    ci/version.txt happens to be unchanged.

    When ci/deploy.sqlite exists, it is exported to src/seed.sql. See
    docs/ci-pipeline-backup-and-restore.md.

.PARAMETER BuildDirectory
    Output directory. Default: .build next to the repository root.

.PARAMETER SkipTests
    Skip ci/test.ps1. Use only for a deliberate retry of an already tested
    revision.

.EXAMPLE
    ./ci/build.ps1
#>
[CmdletBinding()]
param(
    [string]$BuildDirectory = '',
    [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Root = Split-Path -Parent $PSScriptRoot
if (-not $BuildDirectory) { $BuildDirectory = Join-Path $Root '.build' }
$BuildDirectory = [System.IO.Path]::GetFullPath($BuildDirectory)

$Service = 'haushalt'
$SeedSource = Join-Path $Root 'ci/deploy.sqlite'
$SeedTarget = Join-Path $Root 'src/seed.sql'
$versionFilePath = Join-Path $Root 'ci/version.txt'

if (-not $SkipTests -and -not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw "npm not found on PATH"
}

New-Item -ItemType Directory -Path $BuildDirectory -Force | Out-Null
$archive = Join-Path $BuildDirectory "$Service.tar.zst"
$checksum = "$archive.sha256"
$rawTar = Join-Path $BuildDirectory "$Service.tar"
$revisionFile = Join-Path $BuildDirectory 'revision.txt'
$packedVersionFile = Join-Path $BuildDirectory 'version.txt'
$preparedVersionFile = Join-Path $BuildDirectory 'prepared-version.txt'
$seedMarker = Join-Path $BuildDirectory 'seed.txt'

# A new build invalidates any previous pack. Deploy must pack again even when
# ci/version.txt is unchanged.
foreach ($file in @($archive, $checksum, $rawTar, $revisionFile, $packedVersionFile, $preparedVersionFile, $seedMarker)) {
    Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
}
Remove-Item -LiteralPath $SeedTarget -Force -ErrorAction SilentlyContinue

if (-not (Test-Path -LiteralPath $versionFilePath -PathType Leaf)) {
    throw "version file not found: $versionFilePath"
}
$version = ([System.IO.File]::ReadAllText($versionFilePath)).Trim()
if ($version -notmatch '^(\d+)\.(\d+)\.(\d+)$') {
    throw "invalid version '$version' in $versionFilePath (expected MAJOR.MINOR.PATCH)"
}

if (-not $SkipTests) {
    Write-Host 'running ci/test.ps1'
    & (Join-Path $PSScriptRoot 'test.ps1')
    if ($LASTEXITCODE -ne 0) { throw "tests failed (exit $LASTEXITCODE)" }
}

$seedIncluded = $false
if (Test-Path -LiteralPath $SeedSource -PathType Leaf) {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        throw "node not found on PATH (required to export $SeedSource)"
    }
    Write-Warning "ci/deploy.sqlite found: the packed image will replace the production database."
    Write-Host "exporting database seed from $SeedSource"
    & node (Join-Path $Root 'ci/export-seed.js') $SeedSource $SeedTarget
    if ($LASTEXITCODE -ne 0) {
        Remove-Item -LiteralPath $SeedTarget -Force -ErrorAction SilentlyContinue
        throw "database seed export failed (exit $LASTEXITCODE)"
    }
    if (-not (Test-Path -LiteralPath $SeedTarget -PathType Leaf)) {
        throw "database seed export did not create $SeedTarget"
    }
    $seedIncluded = $true
    $seedHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $SeedTarget).Hash.ToLowerInvariant()
    [System.IO.File]::WriteAllText(
        $seedMarker,
        "$seedHash`n",
        (New-Object System.Text.UTF8Encoding($false))
    )
    $seedKiB = [Math]::Round((Get-Item -LiteralPath $SeedTarget).Length / 1KB, 1)
    Write-Host "database seed: $SeedTarget ($seedKiB KiB)"
}

[System.IO.File]::WriteAllText(
    $preparedVersionFile,
    "$version`n",
    (New-Object System.Text.UTF8Encoding($false))
)

$testState = if ($SkipTests) { 'skipped' } else { 'passed' }
Write-Host "prepared version $version (tests $testState)"
if ($seedIncluded) {
    Write-Host "prepared database seed: $SeedTarget"
}
Write-Host "next: run ci/pack.ps1 on the host"
