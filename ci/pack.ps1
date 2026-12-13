#Requires -Version 5.1
<#
.SYNOPSIS
    Builds and packs the container image from a prepared source tree.

.DESCRIPTION
    This script belongs on the host, which has docker and zstd but no npm.

    ci/build.ps1 in the dev container must have written:

      .build/prepared-version.txt
      .build/seed.txt        (only when a database seed is prepared)
      src/seed.sql           (only when a database seed is prepared)

    It produces the image archive that ci/deploy.ps1 uploads:

      .build/haushalt.tar.zst
      .build/haushalt.tar.zst.sha256
      .build/revision.txt
      .build/version.txt
      .build/seed.txt        (kept for ci/deploy.ps1)

    The application version comes from ci/version.txt. This script uses that
    version for the image and then increments the patch part, so ci/version.txt
    points at the next build. .build/version.txt records the version that was
    actually packed.

    Tests are not run here. They belong to ci/build.ps1 in the dev container.
    See docs/ci-pipeline-backup-and-restore.md.

.PARAMETER Platform
    Build platform for the image archive.

.PARAMETER BuildDirectory
    Output directory. Default: .build next to the repository root.

.PARAMETER NoCache
    Pass --no-cache to docker buildx.

.EXAMPLE
    ./ci/pack.ps1

.EXAMPLE
    ./ci/pack.ps1 -NoCache
#>
[CmdletBinding()]
param(
    [string]$Platform = 'linux/amd64',
    [string]$BuildDirectory = '',
    [switch]$NoCache
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Root = Split-Path -Parent $PSScriptRoot
if (-not $BuildDirectory) { $BuildDirectory = Join-Path $Root '.build' }
$BuildDirectory = [System.IO.Path]::GetFullPath($BuildDirectory)

$Service = 'haushalt'
$Image = "homelab/${Service}:latest"
$SeedTarget = Join-Path $Root 'src/seed.sql'
$versionFilePath = Join-Path $Root 'ci/version.txt'

foreach ($tool in @('docker', 'zstd')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "$tool not found on PATH"
    }
}
if (-not (Test-Path -LiteralPath (Join-Path $Root 'Dockerfile') -PathType Leaf)) {
    throw "Dockerfile not found in '$Root'"
}

New-Item -ItemType Directory -Path $BuildDirectory -Force | Out-Null
$archive = Join-Path $BuildDirectory "$Service.tar.zst"
$checksum = "$archive.sha256"
$rawTar = Join-Path $BuildDirectory "$Service.tar"
$revisionFile = Join-Path $BuildDirectory 'revision.txt'
$versionFile = Join-Path $BuildDirectory 'version.txt'
$preparedVersionFile = Join-Path $BuildDirectory 'prepared-version.txt'
$seedMarker = Join-Path $BuildDirectory 'seed.txt'

$preparedVersion = ''
if (Test-Path -LiteralPath $preparedVersionFile -PathType Leaf) {
    $preparedVersion = ([System.IO.File]::ReadAllText($preparedVersionFile)).Trim()
}
if (-not $preparedVersion) {
    throw "no prepared build at '$preparedVersionFile'; run ci/build.ps1 in the dev container first"
}

if (-not (Test-Path -LiteralPath $versionFilePath -PathType Leaf)) {
    throw "version file not found: $versionFilePath"
}
$version = ([System.IO.File]::ReadAllText($versionFilePath)).Trim()
if ($version -notmatch '^(\d+)\.(\d+)\.(\d+)$') {
    throw "invalid version '$version' in $versionFilePath (expected MAJOR.MINOR.PATCH)"
}
if ($preparedVersion -ne $version) {
    throw "prepared version '$preparedVersion' does not match ci/version.txt '$version'; rerun ci/build.ps1"
}

$seedPrepared = Test-Path -LiteralPath $seedMarker -PathType Leaf
$seedSqlExists = Test-Path -LiteralPath $SeedTarget -PathType Leaf
if ($seedPrepared) {
    if (-not $seedSqlExists) {
        throw "seed marker exists but '$SeedTarget' is missing; rerun ci/build.ps1"
    }
    $expectedSeedHash = ([System.IO.File]::ReadAllText($seedMarker)).Trim()
    $actualSeedHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $SeedTarget).Hash.ToLowerInvariant()
    if (-not $expectedSeedHash -or $expectedSeedHash -ne $actualSeedHash) {
        throw "prepared seed does not match .build/seed.txt; rerun ci/build.ps1"
    }
} elseif ($seedSqlExists) {
    throw "src/seed.sql exists without .build/seed.txt; rerun ci/build.ps1"
}

foreach ($file in @($archive, $checksum, $rawTar, $revisionFile, $versionFile)) {
    Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
}

$revision = [DateTime]::UtcNow.ToString('yyyyMMddHHmmssfff')
$git = Get-Command git -ErrorAction SilentlyContinue
if ($git) {
    $commit = @(& git -C $Root rev-parse --short HEAD 2>$null)
    $shortCommit = if ($commit.Count -gt 0) { "$($commit[0])".Trim() } else { '' }
    if ($LASTEXITCODE -eq 0 -and $shortCommit) {
        $revision = "$revision-$shortCommit"
    }
}

if ($seedPrepared) {
    Write-Warning "packing with a database seed: the next deploy will replace the production database."
}

Write-Host "building $Image $version from $Root (revision $revision)"
$buildArgs = @(
    'buildx', 'build',
    '--platform', $Platform,
    '--load',
    '--build-arg', "DEPLOY_REVISION=$revision",
    '--label', 'com.co3d.service=public',
    '--label', "com.co3d.service.name=$Service",
    '--label', "com.co3d.deploy.revision=$revision",
    '-t', $Image
)
if ($NoCache) { $buildArgs += '--no-cache' }
$buildArgs += $Root
& docker @buildArgs
if ($LASTEXITCODE -ne 0) { throw "docker buildx build ($Service) failed (exit $LASTEXITCODE)" }

$labelsJson = & docker image inspect --format '{{json .Config.Labels}}' $Image
if ($LASTEXITCODE -ne 0) { throw "docker image inspect ($Service) failed (exit $LASTEXITCODE)" }
$labels = $labelsJson | ConvertFrom-Json
$labelService = $labels.PSObject.Properties['com.co3d.service']
$labelName = $labels.PSObject.Properties['com.co3d.service.name']
$labelRevision = $labels.PSObject.Properties['com.co3d.deploy.revision']
if (
    $null -eq $labelService -or $labelService.Value -ne 'public' -or
    $null -eq $labelName -or $labelName.Value -ne $Service -or
    $null -eq $labelRevision -or $labelRevision.Value -ne $revision
) {
    throw 'image labels do not match the website contract'
}

& docker save -o $rawTar $Image
if ($LASTEXITCODE -ne 0) { throw "docker save ($Service) failed (exit $LASTEXITCODE)" }

& zstd -T0 -3 -f -o $archive $rawTar
if ($LASTEXITCODE -ne 0) { throw "zstd ($Service) failed (exit $LASTEXITCODE)" }
Remove-Item -LiteralPath $rawTar -Force

$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
$leaf = Split-Path -Leaf $archive
[System.IO.File]::WriteAllText(
    $checksum,
    "$hash  $leaf`n",
    (New-Object System.Text.ASCIIEncoding)
)
[System.IO.File]::WriteAllText(
    $revisionFile,
    "$revision`n",
    (New-Object System.Text.UTF8Encoding($false))
)
[System.IO.File]::WriteAllText(
    $versionFile,
    "$version`n",
    (New-Object System.Text.UTF8Encoding($false))
)

$versionParts = $version.Split('.')
$versionParts[2] = [string](([int]$versionParts[2]) + 1)
$nextVersion = $versionParts -join '.'
[System.IO.File]::WriteAllText(
    $versionFilePath,
    "$nextVersion`n",
    (New-Object System.Text.UTF8Encoding($false))
)

# The generated seed is only needed for this image build. Keep .build/seed.txt
# so deploy can still warn about the restore.
Remove-Item -LiteralPath $SeedTarget -Force -ErrorAction SilentlyContinue

$sizeMiB = [Math]::Round((Get-Item -LiteralPath $archive).Length / 1MB, 1)
Write-Host "archive: $archive ($sizeMiB MiB)"
Write-Host "checksum: $checksum"
Write-Host "revision: $revision"
Write-Host "version: $version (next build: $nextVersion)"
