[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]+$')][string] $HardwareSerial,
    [string] $Adb = (Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe'),
    [switch] $RecoverHostTransport
)
$ErrorActionPreference = 'Stop'

function Get-Transports {
    $listing = & $Adb devices
    if ($LASTEXITCODE) { throw 'Cannot enumerate Android SDK transports.' }
    foreach ($line in $listing) {
        if ($line -match '^(\S+)\s+(device|offline|unauthorized)\s*$') {
            [pscustomobject]@{Selector=$Matches[1]; State=$Matches[2]}
        }
    }
}

function Find-Tablet($Transports) {
    # Prefer USB and the paired discovery name. Already-connected numeric TLS
    # endpoints may survive discovery loss. Verify physical identity in all cases.
    $online = @($Transports | Where-Object State -eq 'device')
    $discoveryPrefix = "adb-$HardwareSerial-"
    $candidates = @($online | Where-Object Selector -ceq $HardwareSerial)
    $candidates += @($online | Where-Object { $_.Selector.StartsWith($discoveryPrefix) })
    $candidates += @($online | Where-Object { $_.Selector -match ':\d+$' })
    foreach ($target in $candidates) {
        try {
            $identity = & $Adb -s $target.Selector shell getprop ro.serialno 2>$null
        } catch {
            # A transport can disappear between enumeration and the shell probe.
            continue
        }
        if ($LASTEXITCODE -eq 0 -and ([string]$identity).Trim() -ceq $HardwareSerial) {
            return $target.Selector
        }
    }
}

$transports = @(Get-Transports)
$selector = Find-Tablet $transports
if ($selector) { return $selector }

if ($RecoverHostTransport) {
    # A paired tablet can advertise a new address/port before adb lists it.
    # Use its TLS connect service, which authenticates with the existing host key.
    $services = & $Adb mdns services
    if ($LASTEXITCODE -eq 0) {
        foreach ($service in $services) {
            if ($service -notmatch '^(\S+)\s+_adb-tls-connect\._tcp\.?\s+(\S+:\d+)\s*$') { continue }
            if (!$Matches[1].StartsWith("adb-$HardwareSerial-", [StringComparison]::Ordinal)) { continue }
            $endpoint = $Matches[2]
            $null = & $Adb connect $endpoint
            $transports = @(Get-Transports)
            $selector = Find-Tablet $transports
            if ($selector) { return $selector }
        }
    }
}

# A server restart interrupts every transport. Only recover a single known
# stalled USB device with no other clients attached; keep host keys and pairing.
if ($RecoverHostTransport -and $transports.Count -eq 1 -and
        $transports[0].Selector -ceq $HardwareSerial -and $transports[0].State -in 'offline','unauthorized') {
    & $Adb kill-server | Out-Null
    if ($LASTEXITCODE) { throw 'Could not stop the local ADB server.' }
    & $Adb start-server | Out-Null
    if ($LASTEXITCODE) { throw 'Could not start the local ADB server.' }
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        $selector = Find-Tablet @(Get-Transports)
        if ($selector) { return $selector }
        Start-Sleep -Milliseconds 300
    } while ([DateTime]::UtcNow -lt $deadline)
}
throw 'No authorized USB or paired wireless transport answered for the requested physical device.'
