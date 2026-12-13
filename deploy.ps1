#Requires -Version 5.1
<#
.SYNOPSIS
    Thin wrapper around ci/deploy.ps1.

.DESCRIPTION
    Keeps the familiar ./deploy.ps1 entry point while the actual prepare, pack and
    publish logic lives in ci/. Parameters are passed through unchanged, for
    example:

      ./deploy.ps1 -EnvironmentOnly
      ./deploy.ps1 -SkipHealthCheck

    Hostname and deploy user are read from ~/.homelab/website.json. The backup,
    build, test, pack, deploy and restore flow is described in
    docs/ci-pipeline-backup-and-restore.md.
#>
[CmdletBinding()]
param(
    [string]$Platform = 'linux/amd64',
    [string]$HomelabConfigPath = "$HOME/.homelab/website.json",
    [string]$ManifestPath = '',
    [string]$ConfigPath = "$HOME/.haushalt/config.json",
    [string]$HealthUrl = 'https://haushalt.co3d.eu/healthz',
    [int]$HealthTimeoutSeconds = 180,
    [switch]$EnvironmentOnly,
    [switch]$SkipHealthCheck,
    [switch]$AllowNoMail,
    [switch]$NoCache
)

$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'ci/deploy.ps1') @PSBoundParameters
$code = $LASTEXITCODE
if ($null -eq $code) { $code = 0 }
exit $code
