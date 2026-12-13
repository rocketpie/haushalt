#Requires -Version 5.1
<#
.SYNOPSIS
    Copies the website SQLite database from the host.

.DESCRIPTION
    The host exposes each website data directory read-only through the
    configured backup user account. This script copies

      /srv/websites/haushalt/data/haushalt.sqlite

    to .backup/yy-MM-ddTHH-mm-ss.sqlite over rsync.

    Only the main database file is copied. Transactions that are still in the
    WAL (haushalt.sqlite-wal) are not included. Stop the app or checkpoint on
    the host if the backup must contain the very latest writes.

    Sidecar files (-wal, -shm) are not pulled. If they appear next to a local
    backup, SQLite created them when that file was opened; they are not part of
    the snapshot. A -wal without its exact main file is useless, and -shm is
    only shared-memory state. See docs/ci-pipeline-backup-and-restore.md.

    The host and backup user are read from ~/.homelab/website.json:

    {
      "hostname": "homelab.example.com",
      "backup-user": "website-backup"
    }

    The user is also the key name, so the private key is expected at
    ~/.ssh/<backup-user>. The remote path stays relative to /srv/websites
    because the key is restricted with rrsync.

    The backup account is read-only. Restoring is a separate host-operator
    procedure. Data files must be group-readable (for example 0640) so the ACL
    grants the backup account access; a 0600 file masks the ACL and makes the
    pull fail with permission errors.

.PARAMETER ConfigPath
    Local homelab config. Default: ~/.homelab/website.json

.PARAMETER BackupDirectory
    Output directory. Default: .backup next to the repository root.

.EXAMPLE
    ./ci/backup.ps1

.EXAMPLE
    ./ci/backup.ps1 -BackupDirectory /srv/backups/haushalt
#>
[CmdletBinding()]
param(
    [string]$ConfigPath = "$HOME/.homelab/website.json",
    [string]$BackupDirectory = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Root = Split-Path -Parent $PSScriptRoot
$Service = 'haushalt'
$DatabaseFile = 'haushalt.sqlite'
if (-not $BackupDirectory) { $BackupDirectory = Join-Path $Root '.backup' }
$BackupDirectory = [System.IO.Path]::GetFullPath($BackupDirectory)

foreach ($tool in @('rsync', 'ssh')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "$tool not found on PATH"
    }
}

function Get-Optional($Object, [string]$Name) {
    if ($null -eq $Object) { return $null }
    $property = $Object.PSObject.Properties[$Name]
    if ($null -eq $property) { return $null }
    return $property.Value
}

function Restrict-FileToOwner([string]$Path) {
    if ($PSVersionTable.PSEdition -eq 'Core' -and [System.Environment]::OSVersion.Platform -eq 'Unix') {
        try {
            $ownerOnly = [System.IO.UnixFileMode]::UserRead -bor [System.IO.UnixFileMode]::UserWrite
            [System.IO.File]::SetUnixFileMode($Path, $ownerOnly)
        } catch {
            Write-Warning "could not restrict '$Path' to owner-only permissions"
        }
    }
}

if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
    throw @"
no config file at '$ConfigPath'
Create it with mode 600, for example:

{
  "hostname": "homelab.example.com",
  "backup-user": "website-backup"
}
"@
}

$resolvedConfig = (Resolve-Path -LiteralPath $ConfigPath).Path
try {
    $configText = [System.IO.File]::ReadAllText($resolvedConfig, [System.Text.Encoding]::UTF8)
    $config = $configText | ConvertFrom-Json
} catch {
    throw "cannot parse '$resolvedConfig' as JSON: $($_.Exception.Message)"
}

$hostname = [string](Get-Optional $config 'hostname')
if (-not $hostname) {
    throw "config.hostname is missing in '$resolvedConfig'"
}
$backupUser = [string](Get-Optional $config 'backup-user')
if (-not $backupUser) {
    throw "config.backup-user is missing in '$resolvedConfig'"
}

$keyPath = Join-Path (Join-Path $HOME '.ssh') $backupUser
if (-not (Test-Path -LiteralPath $keyPath -PathType Leaf)) {
    throw "no ssh key at '$keyPath'"
}
$keyPath = (Resolve-Path -LiteralPath $keyPath).Path -replace '\\', '/'
$rsyncSsh = 'ssh -i "{0}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=15' -f $keyPath
$remote = "{0}@{1}:{2}/data/{3}" -f $backupUser, $hostname, $Service, $DatabaseFile

New-Item -ItemType Directory -Path $BackupDirectory -Force | Out-Null
$timestamp = Get-Date -Format 'yy-MM-ddTHH-mm-ss'
$targetDatabase = Join-Path $BackupDirectory "$timestamp.sqlite"
$collision = 1
while (Test-Path -LiteralPath $targetDatabase) {
    $targetDatabase = Join-Path $BackupDirectory ("{0}-{1}.sqlite" -f $timestamp, $collision)
    $collision++
}
$targetArg = $targetDatabase -replace '\\', '/'
$completed = $false

try {
    Write-Host "copying $remote"
    & rsync -az -e $rsyncSsh $remote $targetArg
    if ($LASTEXITCODE -ne 0) {
        throw "rsync database ($Service) failed (exit $LASTEXITCODE); check that the data directory is readable by $backupUser"
    }
    Restrict-FileToOwner $targetDatabase

    $completed = $true
    $sizeMiB = [Math]::Round((Get-Item -LiteralPath $targetDatabase).Length / 1MB, 1)
    Write-Host "backup: $targetDatabase ($sizeMiB MiB)"
} finally {
    if (-not $completed) {
        Remove-Item -LiteralPath $targetDatabase -Force -ErrorAction SilentlyContinue
    }
}
