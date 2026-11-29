param(
    [Parameter(Mandatory = $true)][string]$Installer,
    [Parameter(Mandatory = $true)][string]$SetupLog,
    [switch]$HostedRunner
)

$ErrorActionPreference = 'Stop'
if ((Get-Process -Id $PID).SessionId -eq 0) { throw 'Expected an interactive setup desktop' }
if ($HostedRunner) {
    if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
        throw 'The wizard observer requires the isolated Windows runner'
    }
} else {
    $computer = Get-CimInstance Win32_ComputerSystem
    if ($computer.Manufacturer -ne 'QEMU' -or $computer.Model -ne 'StreamKit-Win11-Acceptance') {
        throw 'The wizard observer requires the isolated Win11 guest'
    }
}

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

function Invoke-SetupButton([Diagnostics.Process]$Setup, [string]$Caption, [int]$TimeoutSeconds, [string]$PreparationLog = '') {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $buttonType = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
    while ($timer.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
        # A rejected preparation can leave the installer open on an error page.
        if ($PreparationLog -and (Get-Content -LiteralPath $PreparationLog -Encoding UTF8 -Tail 40 -ErrorAction SilentlyContinue |
            Select-String -SimpleMatch 'PrepareToInstall failed:' -Quiet)) {
            Write-Output '{"preparation_rejected":true}'
            throw 'The wizard rejected the upgrade during preparation. The installer message is preserved in the setup log.'
        }
        if ($Setup.HasExited) { throw "Setup closed before showing the expected button, exit $($Setup.ExitCode)" }

        # The Inno loader can own a child process for the dialog itself.
        $processes = @([uint32]$Setup.Id)
        $processes += @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($Setup.Id)" -Property ProcessId |
            ForEach-Object { [uint32]$_.ProcessId })
        foreach ($processId in $processes) {
            $owned = [Windows.Automation.PropertyCondition]::new(
                [Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$processId)
            $windows = [Windows.Automation.AutomationElement]::RootElement.FindAll(
                [Windows.Automation.TreeScope]::Children, $owned)
            foreach ($window in $windows) {
                try {
                    if ($window.Current.IsOffscreen) { continue }
                    foreach ($button in $window.FindAll([Windows.Automation.TreeScope]::Descendants, $buttonType)) {
                        $properties = $button.Current
                        # Inno's Chinese Finish caption can carry its accelerator suffix.
                        $name = $properties.Name -creplace '\(&?[A-Z]\)$', ''
                        if ($properties.IsOffscreen -or !$properties.IsEnabled -or $name -cne $Caption) { continue }
                        $invoke = $null
                        if (!$button.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
                            throw 'The expected setup button does not expose its Invoke action'
                        }
                        $invoke.Invoke()
                        return
                    }
                } catch [Windows.Automation.ElementNotAvailableException] {
                    # The wizard can replace a page between enumeration and lookup.
                }
            }
        }
        Start-Sleep -Milliseconds 350
    }
    throw 'Timed out waiting for the expected setup wizard action'
}

$arguments = @('/SP-', '/NORESTART', '/LANG=zhcn', ('/LOG="' + $SetupLog + '"'))
$setup = Start-Process -FilePath $Installer -ArgumentList $arguments -PassThru -WindowStyle Normal
try {
    $upgrade = -join [char[]]@(0x5347, 0x7EA7)
    $finish = -join [char[]]@(0x5B8C, 0x6210)
    Invoke-SetupButton $setup $upgrade 45
    Write-Output '{"upgrade_button_invoked":true}'
    Invoke-SetupButton $setup $finish 180 $SetupLog
    Write-Output '{"finish_button_invoked":true}'
    if (!$setup.WaitForExit(15000)) { throw 'Setup remained open after Finish' }
    @{install_exit = $setup.ExitCode} | ConvertTo-Json -Compress
} finally {
    $setup.Dispose()
}
