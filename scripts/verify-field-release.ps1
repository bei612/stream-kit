[CmdletBinding()]
param(
    [uri] $ManagementOrigin = 'https://127.0.0.1:9000',
    [string] $Adb = 'adb',
    [string] $DeviceSerial
)

$ErrorActionPreference = 'Stop'
$api = 'https://api.github.com/repos/bei612/stream-kit/releases/latest'
$release = Invoke-RestMethod -Uri $api -Headers @{ 'User-Agent' = 'stream-kit-field-verification' }
if ($release.draft -or $release.prerelease -or $release.tag_name -notmatch '^v\d+\.\d+\.\d+$') {
    throw 'Expected a public stable release.'
}

function Get-ReleaseManifest([string] $Name) {
    $matchesByName = @($release.assets | Where-Object name -ceq $Name)
    if ($matchesByName.Count -ne 1) { throw "Release is missing $Name." }
    $asset = $matchesByName[0]
    $client = New-Object System.Net.WebClient
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        $client.Headers['User-Agent'] = 'stream-kit-field-verification'
        $bytes = $client.DownloadData($asset.browser_download_url)
        $digest = [BitConverter]::ToString($hash.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()
        if ($asset.digest -cne "sha256:$digest") { throw "Published digest mismatch for $Name." }
        return [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
    } finally {
        $hash.Dispose()
        $client.Dispose()
    }
}

$windows = Get-ReleaseManifest 'installer-manifest.json'
$android = Get-ReleaseManifest 'android-provenance.json'
$version = $release.tag_name.Substring(1)
if ($windows.release_version -cne $version -or $android.version -cne $version -or
    $windows.commit -notmatch '^[0-9a-f]{40}$' -or $windows.commit -cne $android.source_commit) {
    throw 'Release manifests disagree on version or source commit.'
}

$service = Get-CimInstance Win32_Service -Filter "Name='StreamKitOrchestrator'"
if ($service.PathName -notmatch '^\s*(?:"([^"]+\.exe)"|([^\s"]+\.exe))(?:\s|$)') {
    throw 'Cannot locate the installed Windows service executable.'
}
$executable = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
$installRoot = Split-Path -Parent (Split-Path -Parent $executable)
$manifest = Join-Path $installRoot 'platform-manifest.json'
$health = (Invoke-RestMethod -Uri ([uri]::new($ManagementOrigin, '/api/v1/health')) -TimeoutSec 10).data
$windowsCurrent = $service.State -eq 'Running' -and $service.StartMode -eq 'Auto' -and
    $health.commit -ceq $windows.commit -and
    (Get-FileHash -LiteralPath $manifest).Hash -eq $windows.payload_manifest_sha256

[string[]] $selector = if ($DeviceSerial) { '-s', $DeviceSerial } else { '-d' }
function Read-Device([string[]] $Arguments) {
    $result = & $Adb @selector @Arguments
    if ($LASTEXITCODE -ne 0) { throw 'The selected Android device did not complete an ADB command.' }
    return ($result -join "`n").Trim()
}

$package = $android.application_id
if ($package -cne 'io.github.bei612.streamkit') { throw 'Unexpected Android package identity.' }
$installedPath = Read-Device @('shell', 'pm', 'path', $package)
if ($installedPath -notmatch '^package:(/data/app/[A-Za-z0-9_./=+~-]+/base\.apk)$') {
    throw 'Cannot locate the installed client APK on this device.'
}
$apkPath = $Matches[1]
$apkDigest = (Read-Device @('shell', 'sha256sum', $apkPath)).Split(' ')[0]
$packageInfo = Read-Device @('shell', 'dumpsys', 'package', $package)
$installedCode = [regex]::Match($packageInfo, '(?m)^\s*versionCode=(\d+)\b').Groups[1].Value
$installedName = [regex]::Match($packageInfo, '(?m)^\s*versionName=(\S+)').Groups[1].Value
$androidCurrent = $installedCode -ceq [string]$android.version_code -and
    $installedName -ceq $version -and $apkDigest -ceq $android.apk_sha256

[pscustomobject]@{
    release = $release.tag_name
    release_url = $release.html_url
    source_commit = $windows.commit
    windows_commit = $health.commit
    windows_service = $service.State
    windows_start_mode = $service.StartMode
    windows_current = $windowsCurrent
    android_version = $installedName
    android_version_code = $installedCode
    android_apk_sha256 = $apkDigest
    android_current = $androidCurrent
} | ConvertTo-Json
if (-not ($windowsCurrent -and $androidCurrent)) { exit 1 }
