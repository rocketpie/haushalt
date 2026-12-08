#Requires -Version 5.1
<#
.SYNOPSIS
    CI/CD Process. Build and publish the Haushalt website and its environment.

.DESCRIPTION
    Publishes to the website contract:

      website.json
      haushalt.tar.zst
      haushalt.tar.zst.sha256
      environment.env

    The environment file is generated from ~/.haushalt/config.json (see config.example.json) 
    and uploaded with mode 600. The host installs it as
    /srv/websites/haushalt/environment.env (mode 0600) and passes it to the
    container with Compose env_file. Secrets are never put in the image or
    website.json.

    Use -EnvironmentOnly to update only website.json/environment.env without
    rebuilding the image. The host reuses the recorded image.

.PARAMETER Remote
    SSH destination for the website-publish account.

.PARAMETER Platform
    Build platform for the image archive.

.PARAMETER KeyPath
    Private key for the website-publish account.

.PARAMETER ManifestPath
    Website manifest. Default: website.json next to this script.

.PARAMETER ConfigPath
    Local SMTP config. Default: ~/.haushalt/config.json

.PARAMETER HealthUrl
    Public health endpoint checked after the deploy.

.PARAMETER HealthTimeoutSeconds
    How long to wait for the new revision/environment to become healthy.

.EXAMPLE
    ./deploy.ps1

.EXAMPLE
    ./deploy.ps1 -EnvironmentOnly

.EXAMPLE
    ./deploy.ps1 -NoCache -SkipHealthCheck
#>
[CmdletBinding()]
param(
    [string]$Remote = 'website-publish@v22017022792944432.nicesrv.de',
    [string]$Platform = 'linux/amd64',
    [string]$KeyPath = "$HOME/.ssh/website-publish",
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

$Service = 'haushalt'
$Image = "homelab/${Service}:latest"
$Context = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
if (-not $ManifestPath) { $ManifestPath = Join-Path $Context 'website.json' }

$requiredTools = @('rsync', 'ssh')
if (-not $EnvironmentOnly) { $requiredTools += 'docker', 'zstd' }
foreach ($tool in $requiredTools) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "$tool not found on PATH"
    }
}
if (-not (Test-Path -LiteralPath $KeyPath -PathType Leaf)) {
    throw "no ssh key at '$KeyPath'"
}
if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
    throw "no website manifest at '$ManifestPath'"
}
if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
    throw @"
no config file at '$ConfigPath'
Create it with mode 600, for example:

{
  "baseUrl": "https://haushalt.co3d.eu",
  "mail": {
    "host": "smtp.mailbox.org",
    "port": 465,
    "secure": true,
    "user": "haushalt-admin@co3d.eu",
    "pass": "mailbox-app-password",
    "from": "Haushalt <haushalt-admin@co3d.eu>"
  }
}
"@
}
if (-not $EnvironmentOnly -and -not (Test-Path -LiteralPath (Join-Path $Context 'Dockerfile') -PathType Leaf)) {
    throw "Dockerfile not found in build context '$Context'"
}

function Get-Optional($Object, [string]$Name) {
    if ($null -eq $Object) { return $null }
    $property = $Object.PSObject.Properties[$Name]
    if ($null -eq $property) { return $null }
    return $property.Value
}

function Assert-LastExit([string]$What) {
    if ($LASTEXITCODE -ne 0) { throw "$What failed (exit $LASTEXITCODE)" }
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
$baseUrl = if ($baseUrlValue) { ([string]$baseUrlValue).TrimEnd('/') } else { 'https://haushalt.co3d.eu' }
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
foreach ($requiredKey in 'BASE_URL', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS_B64', 'MAIL_FROM') {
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
$tar = Join-Path $temp "$Service.tar"
$archive = Join-Path $temp "$Service.tar.zst"
$checksum = "$archive.sha256"
$marker = Join-Path $temp "$Service.deploy"
$environmentFile = Join-Path $temp 'environment.env'
$archiveArg = $archive -replace '\\', '/'
$checksumArg = $checksum -replace '\\', '/'
$markerArg = $marker -replace '\\', '/'
$environmentArg = $environmentFile -replace '\\', '/'
$manifestArg = $resolvedManifest -replace '\\', '/'

$revision = [DateTime]::UtcNow.ToString('yyyyMMddHHmmssfff')
$git = Get-Command git -ErrorAction SilentlyContinue
if ($git) {
    $commit = @(& git -C $Context rev-parse --short HEAD 2>$null)
    $shortCommit = if ($commit.Count -gt 0) { "$($commit[0])".Trim() } else { '' }
    if ($LASTEXITCODE -eq 0 -and $shortCommit) {
        $revision = "$revision-$shortCommit"
    }
}

New-Item -ItemType Directory -Path $temp -Force | Out-Null
[System.IO.File]::WriteAllText(
    $environmentFile,
    $envContent,
    (New-Object System.Text.UTF8Encoding($false))
)
Restrict-FileToOwner $environmentFile

try {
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
        # ---- build exactly the image the host expects ----
        Write-Host "building $Image from $Context (revision $revision)"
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
        $buildArgs += $Context
        & docker @buildArgs
        Assert-LastExit "docker buildx build ($Service)"

        $labelsJson = & docker image inspect --format '{{json .Config.Labels}}' $Image
        Assert-LastExit "docker image inspect ($Service)"
        $labels = $labelsJson | ConvertFrom-Json
        if (
            (Get-Optional $labels 'com.co3d.service') -ne 'public' -or
            (Get-Optional $labels 'com.co3d.service.name') -ne $Service -or
            (Get-Optional $labels 'com.co3d.deploy.revision') -ne $revision
        ) {
            throw "image labels do not match the website contract"
        }

        # ---- package and checksum ----
        & docker save -o $tar $Image
        Assert-LastExit "docker save ($Service)"
        & zstd -T0 -3 -f -o $archive $tar
        Assert-LastExit "zstd ($Service)"
        Remove-Item -LiteralPath $tar -Force

        $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
        $leaf = Split-Path -Leaf $archive
        [System.IO.File]::WriteAllText(
            $checksum,
            "$hash  $leaf`n",
            (New-Object System.Text.ASCIIEncoding)
        )
        Write-Host "archive: $leaf ($([Math]::Round((Get-Item -LiteralPath $archive).Length / 1MB, 1)) MiB)"

        # environment.env is deliberately uploaded separately with mode 600.
        # --delete removes stale bundle files but must not remove the env file
        # while we are about to replace it.
        & rsync -az --delete --chmod=D755,F644 --exclude='environment.env' -e $rsyncSsh `
            $manifestArg $archiveArg $checksumArg `
            "${Remote}:incoming/$Service/"
        Assert-LastExit "rsync image bundle ($Service)"
    } else {
        # Environment-only update: remove the previous archive so the host
        # takes the environment-only path and reuses its recorded image.
        & rsync -az --delete --chmod=D755,F644 --exclude='environment.env' -e $rsyncSsh `
            $manifestArg `
            "${Remote}:incoming/$Service/"
        Assert-LastExit "rsync manifest ($Service)"
    }

    & rsync -az --chmod=F600 -e $rsyncSsh `
        $environmentArg `
        "${Remote}:incoming/$Service/"
    Assert-LastExit "rsync environment.env ($Service)"

    # The host consumes the marker before doing any work. An empty file is
    # enough; the filename is the website name.
    [System.IO.File]::WriteAllText($marker, '')
    & rsync -az -e $rsyncSsh $markerArg "${Remote}:triggers/"
    Assert-LastExit "rsync deploy marker ($Service)"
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
        Write-Warning "health check skipped; the new revision and mail configuration were not verified"
    }

    Write-Host "$Service published: $Image"
} finally {
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
