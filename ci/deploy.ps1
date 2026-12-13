#Requires -Version 5.1
<#
.SYNOPSIS
    Reuses or builds the Haushalt image and publishes it.

.DESCRIPTION
    Publishes to the website contract:

      website.json
      haushalt.tar.zst
      haushalt.tar.zst.sha256
      environment.env

    The environment file is generated from ~/.haushalt/config.json (see
    config.example.json) and uploaded with mode 600. The host installs it as
    /srv/websites/haushalt/environment.env (mode 0600) and passes it to the
    container with Compose env_file. Secrets are never put in the image or
    website.json.

    A pack is reused when .build/version.txt is the version before the one in
    ci/version.txt and the archive, checksum and revision files are present.
    Otherwise ci/pack.ps1 runs. The source must already have been prepared by
    ci/build.ps1 in the dev container. -NoCache forces a re-pack. With
    -EnvironmentOnly the script updates only website.json/environment.env and
    reuses the recorded image.

    When the prepared build includes a database seed (.build/seed.txt), the app
    applies it once on startup, replacing the live database after writing a
    pre-seed backup to DATA_DIR/backups/. The local ci/deploy.sqlite is removed
    after a successful deploy.

    The backup, build, test, pack, deploy and restore flow is described in
    docs/ci-pipeline-backup-and-restore.md.

    Hostname and deploy user come from ~/.homelab/website.json; the user is
    also the key name, so the key is read from ~/.ssh/<deploy-user>.

.PARAMETER Platform
    Build platform for the image archive.

.PARAMETER HomelabConfigPath
    Local homelab config. Default: ~/.homelab/website.json
    Provides hostname and deploy-user.

.PARAMETER ManifestPath
    Website manifest. Default: website.json next to the repository root.

.PARAMETER ConfigPath
    Local SMTP/admin config. Default: ~/.haushalt/config.json

.PARAMETER HealthUrl
    Public health endpoint checked after the deploy.

.PARAMETER HealthTimeoutSeconds
    How long to wait for the new revision/environment to become healthy.

.PARAMETER NoCache
    Force ci/pack.ps1 with --no-cache instead of reusing the current pack.

.EXAMPLE
    ./deploy.ps1

.EXAMPLE
    ./deploy.ps1 -EnvironmentOnly

.EXAMPLE
    ./deploy.ps1 -NoCache -SkipHealthCheck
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
Set-StrictMode -Version Latest
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {
    # PowerShell 7 / newer .NET handles this automatically.
}

$Root = Split-Path -Parent $PSScriptRoot
$Service = 'haushalt'
$Image = "homelab/${Service}:latest"
$BuildDirectory = Join-Path $Root '.build'
$SeedSource = Join-Path $Root 'ci/deploy.sqlite'
$SeedMarker = Join-Path $BuildDirectory 'seed.txt'
$archive = Join-Path $BuildDirectory "$Service.tar.zst"
$checksum = "$archive.sha256"
$revisionFile = Join-Path $BuildDirectory 'revision.txt'
$packedVersionFile = Join-Path $BuildDirectory 'version.txt'
$preparedVersionFile = Join-Path $BuildDirectory 'prepared-version.txt'
$versionFilePath = Join-Path $Root 'ci/version.txt'
if (-not $ManifestPath) { $ManifestPath = Join-Path $Root 'website.json' }

$localSeed = Test-Path -LiteralPath $SeedSource -PathType Leaf
$seedPrepared = Test-Path -LiteralPath $SeedMarker -PathType Leaf

$nextVersion = ''
if (Test-Path -LiteralPath $versionFilePath -PathType Leaf) {
    $nextVersion = ([System.IO.File]::ReadAllText($versionFilePath)).Trim()
}
$packedVersion = ''
if (Test-Path -LiteralPath $packedVersionFile -PathType Leaf) {
    $packedVersion = ([System.IO.File]::ReadAllText($packedVersionFile)).Trim()
}
$packIsCurrent = $false
if (-not $NoCache -and $packedVersion -match '^(\d+)\.(\d+)\.(\d+)$') {
    $versionParts = $packedVersion.Split('.')
    $expectedNextVersion = '{0}.{1}.{2}' -f $versionParts[0], $versionParts[1], ([int]$versionParts[2] + 1)
    $packIsCurrent = (
        $expectedNextVersion -eq $nextVersion -and
        (Test-Path -LiteralPath $archive -PathType Leaf) -and
        (Test-Path -LiteralPath $checksum -PathType Leaf) -and
        (Test-Path -LiteralPath $revisionFile -PathType Leaf)
    )
}
$packNeeded = -not $EnvironmentOnly -and -not $packIsCurrent

if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
    throw "no website manifest at '$ManifestPath'"
}
if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
    throw @"
no config file at '$ConfigPath'
Create it with mode 600, for example:

{
  "baseUrl": "https://haushalt.example.com",
  "adminEmail": "admin@example.com",
  "mail": {
    "host": "smtp.mailbox.org",
    "port": 465,
    "secure": true,
    "user": "haushalt@example.com",
    "pass": "mail-app-password",
    "from": "Haushalt <haushalt@example.com>"
  }
}
"@
}

if (-not $EnvironmentOnly -and $localSeed -and -not $seedPrepared) {
    throw "ci/deploy.sqlite exists but the build has no prepared seed; run ci/build.ps1 in the dev container first"
}

if ($packNeeded) {
    if (-not (Test-Path -LiteralPath $preparedVersionFile -PathType Leaf)) {
        throw "no prepared build at '$preparedVersionFile'; run ci/build.ps1 in the dev container first"
    }
    $preparedVersion = ([System.IO.File]::ReadAllText($preparedVersionFile)).Trim()
    if ($preparedVersion -ne $nextVersion) {
        throw "prepared version '$preparedVersion' does not match ci/version.txt '$nextVersion'; rerun ci/build.ps1"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $Root 'Dockerfile') -PathType Leaf)) {
        throw "Dockerfile not found in '$Root'"
    }
}

$requiredTools = @('rsync', 'ssh')
foreach ($tool in $requiredTools) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "$tool not found on PATH"
    }
}
if ($packNeeded) {
    foreach ($tool in @('docker', 'zstd')) {
        if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
            throw "$tool not found on PATH; pack is needed. Run ci/pack.ps1 on the host or pass -EnvironmentOnly."
        }
    }
}

$seedIncluded = $false
if ($EnvironmentOnly) {
    if ($localSeed) {
        Write-Warning "ci/deploy.sqlite is ignored with -EnvironmentOnly; run a normal deploy to restore it."
    }
} elseif ($seedPrepared) {
    $seedIncluded = $true
    if ($localSeed) {
        $seedMiB = [Math]::Round((Get-Item -LiteralPath $SeedSource).Length / 1MB, 1)
        Write-Warning "ci/deploy.sqlite found ($seedMiB MiB): the packed image contains a database seed and this deploy will overwrite the production database. A pre-seed backup is created on the host."
    } else {
        Write-Warning "the prepared build contains a database seed: this deploy will overwrite the production database. A pre-seed backup is created on the host."
    }
}

function Get-Optional($Object, [string]$Name) {
    if ($null -eq $Object) { return $null }
    $property = $Object.PSObject.Properties[$Name]
    if ($null -eq $property) { return $null }
    return $property.Value
}

function ConvertTo-EnvLiteral([string]$Name, [string]$Value) {
    if ($null -eq $Value) { $Value = '' }
    if ($Value -match "[`r`n']") {
        throw "$Name contains a newline or single quote, which cannot be represented safely in environment.env"
    }
    return "'$Value'"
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

if (-not (Test-Path -LiteralPath $HomelabConfigPath -PathType Leaf)) {
    throw @"
no homelab config at '$HomelabConfigPath'
Create it with mode 600, for example:

{
  "hostname": "homelab.example.com",
  "deploy-user": "website-publish"
}
"@
}

$resolvedHomelabConfig = (Resolve-Path -LiteralPath $HomelabConfigPath).Path
try {
    $homelabConfigText = [System.IO.File]::ReadAllText($resolvedHomelabConfig, [System.Text.Encoding]::UTF8)
    $homelabConfig = $homelabConfigText | ConvertFrom-Json
} catch {
    throw "cannot parse '$resolvedHomelabConfig' as JSON: $($_.Exception.Message)"
}

$hostname = [string](Get-Optional $homelabConfig 'hostname')
if (-not $hostname) {
    throw "config.hostname is missing in '$resolvedHomelabConfig'"
}
$deployUser = [string](Get-Optional $homelabConfig 'deploy-user')
if (-not $deployUser) {
    throw "config.deploy-user is missing in '$resolvedHomelabConfig'"
}

$KeyPath = Join-Path (Join-Path $HOME '.ssh') $deployUser
if (-not (Test-Path -LiteralPath $KeyPath -PathType Leaf)) {
    throw "no ssh key at '$KeyPath'"
}
$KeyPath = (Resolve-Path -LiteralPath $KeyPath).Path
$Remote = "$deployUser@$hostname"

$resolvedManifest = (Resolve-Path -LiteralPath $ManifestPath).Path
try {
    $manifestText = [System.IO.File]::ReadAllText($resolvedManifest, [System.Text.Encoding]::UTF8)
    $manifest = $manifestText | ConvertFrom-Json
} catch {
    throw "cannot parse '$resolvedManifest' as JSON: $($_.Exception.Message)"
}

if ([int](Get-Optional $manifest 'schemaVersion') -ne 1) {
    throw "website.json must use schemaVersion 1"
}
if ([string](Get-Optional $manifest 'name') -ne $Service) {
    throw "website.json name must be '$Service'"
}
if ([int](Get-Optional $manifest 'port') -ne 8080) {
    throw "website.json port must be 8080"
}
$domains = Get-Optional $manifest 'domains'
if ($null -eq $domains -or @($domains).Count -eq 0 -or -not (@($domains) | Where-Object { $_ })) {
    throw "website.json must declare at least one domain"
}

$resolvedConfig = (Resolve-Path -LiteralPath $ConfigPath).Path
if ($PSVersionTable.PSEdition -eq 'Core' -and [System.Environment]::OSVersion.Platform -eq 'Unix') {
    try {
        $mode = [System.IO.File]::GetUnixFileMode($resolvedConfig)
        $tooOpen =
            [System.IO.UnixFileMode]::GroupRead -bor
            [System.IO.UnixFileMode]::GroupWrite -bor
            [System.IO.UnixFileMode]::OtherRead -bor
            [System.IO.UnixFileMode]::OtherWrite
        if (($mode -band $tooOpen) -ne 0) {
            Write-Warning "config is readable/writable by group or other; run: chmod 600 '$resolvedConfig'"
        }
    } catch {
        # Best effort only; the file is still read below.
    }
}

try {
    $configText = [System.IO.File]::ReadAllText($resolvedConfig, [System.Text.Encoding]::UTF8)
    $config = $configText | ConvertFrom-Json
} catch {
    throw "cannot parse '$resolvedConfig' as JSON: $($_.Exception.Message)"
}

$adminEmail = [string](Get-Optional $config 'adminEmail')
if (-not $adminEmail) {
    throw "config.adminEmail is required; it seeds the admin on a new database"
}
$mail = Get-Optional $config 'mail'
if ($null -eq $mail) {
    throw "config.mail is missing in '$resolvedConfig'"
}
$smtpHost = [string](Get-Optional $mail 'host')
$smtpUser = [string](Get-Optional $mail 'user')
$smtpPass = [string](Get-Optional $mail 'pass')
$smtpPortValue = Get-Optional $mail 'port'
$smtpPort = 465
if ($null -ne $smtpPortValue) {
    try {
        $smtpPort = [int]$smtpPortValue
    } catch {
        throw "config.mail.port must be a number"
    }
}
if ($smtpPort -lt 1 -or $smtpPort -gt 65535) {
    throw "config.mail.port is out of range"
}
$smtpSecureValue = Get-Optional $mail 'secure'
$smtpSecure = $smtpPort -eq 465
if ($null -ne $smtpSecureValue) {
    $smtpSecure = "$smtpSecureValue".ToLowerInvariant() -in @('true', '1', 'yes')
}
$baseUrlValue = Get-Optional $config 'baseUrl'
$baseUrl = if ($baseUrlValue) { ([string]$baseUrlValue).TrimEnd('/') } else { 'https://haushalt.example.com' }
$mailFromValue = Get-Optional $mail 'from'
$mailFrom = if ($mailFromValue) { [string]$mailFromValue } else { "Haushalt <$smtpUser>" }

$assistant = Get-Optional $config 'assistant'
$assistantProvider = 'mock'
$assistantBaseUrl = 'https://opencode.ai/inference/go'
$assistantApiKey = ''
$assistantModel = 'gpt-6-luna'
$assistantTimeout = 15000
if ($null -ne $assistant) {
    $assistantProviderValue = Get-Optional $assistant 'provider'
    if ($assistantProviderValue) {
        $assistantProvider = ([string]$assistantProviderValue).Trim().ToLowerInvariant()
    }
    $assistantBaseUrlValue = Get-Optional $assistant 'baseUrl'
    if ($assistantBaseUrlValue) {
        $assistantBaseUrl = ([string]$assistantBaseUrlValue).TrimEnd('/')
    }
    $assistantApiKey = [string](Get-Optional $assistant 'apiKey')
    $assistantModelValue = Get-Optional $assistant 'model'
    if ($assistantModelValue) {
        $assistantModel = [string]$assistantModelValue
    }
    $assistantTimeoutValue = Get-Optional $assistant 'timeoutMs'
    if ($null -ne $assistantTimeoutValue) {
        try {
            $assistantTimeout = [int]$assistantTimeoutValue
        } catch {
            throw "config.assistant.timeoutMs must be a number"
        }
        if ($assistantTimeout -lt 1000 -or $assistantTimeout -gt 60000) {
            throw "config.assistant.timeoutMs is out of range (1000-60000)"
        }
    }
    if (@('mock', 'openai', 'none') -notcontains $assistantProvider) {
        throw "config.assistant.provider must be 'mock', 'openai' or 'none'"
    }
    if ($assistantProvider -eq 'openai' -and -not $assistantApiKey) {
        throw "config.assistant.apiKey is required when config.assistant.provider is 'openai'"
    }
}

if (-not $smtpHost -or -not $smtpUser -or -not $smtpPass) {
    throw "config.mail.host, config.mail.user and config.mail.pass are required"
}

$passwordB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($smtpPass))
$envLines = @(
    ('BASE_URL=' + (ConvertTo-EnvLiteral 'BASE_URL' $baseUrl)),
    ('ADMIN_EMAIL=' + (ConvertTo-EnvLiteral 'ADMIN_EMAIL' $adminEmail)),
    ('SMTP_HOST=' + (ConvertTo-EnvLiteral 'SMTP_HOST' $smtpHost)),
    ('SMTP_PORT=' + (ConvertTo-EnvLiteral 'SMTP_PORT' "$smtpPort")),
    ('SMTP_SECURE=' + (ConvertTo-EnvLiteral 'SMTP_SECURE' $(if ($smtpSecure) { '1' } else { '0' }))),
    ('SMTP_USER=' + (ConvertTo-EnvLiteral 'SMTP_USER' $smtpUser)),
    ('SMTP_PASS_B64=' + (ConvertTo-EnvLiteral 'SMTP_PASS_B64' $passwordB64)),
    ('MAIL_FROM=' + (ConvertTo-EnvLiteral 'MAIL_FROM' $mailFrom))
)
if ($null -ne $assistant) {
    $envLines += @(
        ('ASSISTANT_PROVIDER=' + (ConvertTo-EnvLiteral 'ASSISTANT_PROVIDER' $assistantProvider)),
        ('ASSISTANT_BASE_URL=' + (ConvertTo-EnvLiteral 'ASSISTANT_BASE_URL' $assistantBaseUrl)),
        ('ASSISTANT_API_KEY=' + (ConvertTo-EnvLiteral 'ASSISTANT_API_KEY' $assistantApiKey)),
        ('ASSISTANT_MODEL=' + (ConvertTo-EnvLiteral 'ASSISTANT_MODEL' $assistantModel)),
        ('ASSISTANT_TIMEOUT_MS=' + (ConvertTo-EnvLiteral 'ASSISTANT_TIMEOUT_MS' "$assistantTimeout"))
    )
}
$envContent = ($envLines -join "`n") + "`n"
foreach ($requiredKey in 'BASE_URL', 'ADMIN_EMAIL', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS_B64', 'MAIL_FROM') {
    if ($envContent -notmatch "(?m)^$([regex]::Escape($requiredKey))=") {
        throw "generated environment.env is missing $requiredKey"
    }
}
if ($null -ne $assistant) {
    foreach ($requiredKey in 'ASSISTANT_PROVIDER', 'ASSISTANT_BASE_URL', 'ASSISTANT_API_KEY', 'ASSISTANT_MODEL', 'ASSISTANT_TIMEOUT_MS') {
        if ($envContent -notmatch "(?m)^$([regex]::Escape($requiredKey))=") {
            throw "generated environment.env is missing $requiredKey"
        }
    }
}

$key = (Resolve-Path -LiteralPath $KeyPath).Path -replace '\\', '/'
$rsyncSsh = 'ssh -i "{0}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=15' -f $key

$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("haushalt-deploy-" + [Guid]::NewGuid().ToString('N'))
$environmentFile = Join-Path $temp 'environment.env'
$marker = Join-Path $temp "$Service.deploy"
$environmentArg = $environmentFile -replace '\\', '/'
$markerArg = $marker -replace '\\', '/'
$manifestArg = $resolvedManifest -replace '\\', '/'

$revision = ''
$archiveArg = $archive -replace '\\', '/'
$checksumArg = $checksum -replace '\\', '/'

New-Item -ItemType Directory -Path $temp -Force | Out-Null
[System.IO.File]::WriteAllText(
    $environmentFile,
    $envContent,
    (New-Object System.Text.UTF8Encoding($false))
)
Restrict-FileToOwner $environmentFile

try {
    if ($packNeeded) {
        Write-Host "pack is not current (packed '$packedVersion', next '$nextVersion'); running ci/pack.ps1"
        & (Join-Path $PSScriptRoot 'pack.ps1') -Platform $Platform -NoCache:$NoCache
        if ($LASTEXITCODE -ne 0) { throw "pack failed (exit $LASTEXITCODE)" }
    } elseif (-not $EnvironmentOnly) {
        $packedRevision = ([System.IO.File]::ReadAllText($revisionFile)).Trim()
        Write-Host "using existing pack: version '$packedVersion' (revision '$packedRevision')"
    }

    if (-not $EnvironmentOnly) {
        if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) {
            throw "pack artifact missing: $archive"
        }
        if (-not (Test-Path -LiteralPath $checksum -PathType Leaf)) {
            throw "pack checksum missing: $checksum"
        }
        if (-not (Test-Path -LiteralPath $packedVersionFile -PathType Leaf)) {
            throw "pack version missing: $packedVersionFile"
        }
        if ($seedIncluded -and -not (Test-Path -LiteralPath $SeedMarker -PathType Leaf)) {
            throw "pack did not record the database seed: $SeedMarker"
        }
        $revision = ([System.IO.File]::ReadAllText($revisionFile)).Trim()
        if (-not $revision) { throw "pack revision missing: $revisionFile" }
    }

    $remoteHost = (($Remote -split '@')[-1]) -replace ':\d+$', ''
    try {
        $addresses = [System.Net.Dns]::GetHostAddresses($remoteHost) |
            ForEach-Object { $_.IPAddressToString }
    } catch {
        throw "cannot resolve '$remoteHost': $($_.Exception.Message)"
    }
    Write-Host "publish target: $Remote -> $($addresses -join ', ')"
    Write-Host "manifest: $resolvedManifest"

    if (-not $EnvironmentOnly) {
        # environment.env is deliberately uploaded separately with mode 600.
        # --delete removes stale bundle files but must not remove the env file
        # while we are about to replace it.
        & rsync -az --delete --chmod=D755,F644 --exclude='environment.env' -e $rsyncSsh `
            $manifestArg $archiveArg $checksumArg `
            "${Remote}:incoming/$Service/"
        if ($LASTEXITCODE -ne 0) { throw "rsync image bundle ($Service) failed (exit $LASTEXITCODE)" }
    } else {
        # Environment-only update: remove the previous archive so the host
        # takes the environment-only path and reuses its recorded image.
        & rsync -az --delete --chmod=D755,F644 --exclude='environment.env' -e $rsyncSsh `
            $manifestArg `
            "${Remote}:incoming/$Service/"
        if ($LASTEXITCODE -ne 0) { throw "rsync manifest ($Service) failed (exit $LASTEXITCODE)" }
    }

    & rsync -az --chmod=F600 -e $rsyncSsh `
        $environmentArg `
        "${Remote}:incoming/$Service/"
    if ($LASTEXITCODE -ne 0) { throw "rsync environment.env ($Service) failed (exit $LASTEXITCODE)" }

    # The host consumes the marker before doing any work. An empty file is
    # enough; the filename is the website name.
    [System.IO.File]::WriteAllText($marker, '')
    & rsync -az -e $rsyncSsh $markerArg "${Remote}:triggers/"
    if ($LASTEXITCODE -ne 0) { throw "rsync deploy marker ($Service) failed (exit $LASTEXITCODE)" }
    Write-Host "${Service}: marker uploaded; waiting for the host to publish"

    # ---- public health check ----
    if (-not $SkipHealthCheck -and $HealthUrl) {
        $verified = $false
        $mailConfigured = $null
        $lastProblem = 'no response yet'
        $deadline = (Get-Date).AddSeconds($HealthTimeoutSeconds)
        while (-not $verified -and (Get-Date) -lt $deadline) {
            try {
                $health = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 8
                $healthRevision = Get-Optional $health 'revision'
                $healthMail = Get-Optional $health 'mail'
                $revisionOk = $EnvironmentOnly -or ($healthRevision -eq $revision)
                $mailOk = $AllowNoMail -or ($healthMail -eq $true)
                if ((Get-Optional $health 'ok') -eq $true -and $revisionOk -and $mailOk) {
                    $verified = $true
                    $mailConfigured = $healthMail
                } elseif ((Get-Optional $health 'ok') -eq $true -and $revisionOk) {
                    $lastProblem = "waiting for mail=true (got '$healthMail'); check environment.env installation"
                } else {
                    $lastProblem = "waiting for revision '$revision' (got '$healthRevision')"
                }
            } catch {
                $lastProblem = $_.Exception.Message
            }
            if (-not $verified) { Start-Sleep -Seconds 2 }
        }
        if (-not $verified) {
            throw "${Service}: health check failed at ${HealthUrl}: $lastProblem"
        }
        Write-Host "${Service}: healthy at $HealthUrl (revision '$healthRevision', mail '$mailConfigured')"
    } else {
        Write-Warning 'health check skipped; the new revision and mail configuration were not verified'
    }

    if ($seedIncluded) {
        if ($localSeed) {
            try {
                Remove-Item -LiteralPath $SeedSource -Force -ErrorAction Stop
                Write-Host "removed local database seed: $SeedSource"
            } catch {
                Write-Warning "could not remove local database seed '$SeedSource': $($_.Exception.Message)"
            }
        }
        # Mark the build's seed as consumed so later deploys of the same image
        # do not warn about a restore that already happened.
        Remove-Item -LiteralPath $SeedMarker -Force -ErrorAction SilentlyContinue
    }

    Write-Host "$Service published: $Image"
} finally {
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
