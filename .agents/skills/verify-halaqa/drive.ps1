param(
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9]+(?:-[a-z0-9]+)*$')][string]$Label,
    [ValidateRange(1024, 65535)][int]$Port,
    [string[]]$Spec = @(),
    [string]$Grep
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../../..").Path
$evidence = Join-Path $root ".artifacts/verification/$Label"
$settings = @{
    PLAYWRIGHT_PORT = $null
    PLAYWRIGHT_HTML_OUTPUT_DIR = (Join-Path $evidence 'html')
    PLAYWRIGHT_HTML_OPEN = 'never'
    PLAYWRIGHT_JSON_OUTPUT_FILE = (Join-Path $evidence 'report.json')
    TEST_RAILWAY_DATABASE_URL = $null
    TEST_RUST_BROWSER_BINARY = $null
}
$previous = @{}

New-Item -ItemType Directory -Path $evidence | Out-Null
$log = Join-Path $evidence 'run.log'
Push-Location $root
try {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
    try {
        $listener.Start()
        $settings.PLAYWRIGHT_PORT = [string]$listener.LocalEndpoint.Port
    } finally {
        $listener.Stop()
    }

    foreach ($name in $settings.Keys) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name)
        [Environment]::SetEnvironmentVariable($name, $settings[$name])
    }
    $arguments = @(
        'run', 'verify:ui', '--reporter=list,html,json', '--trace=retain-on-failure',
        "--output=$(Join-Path $evidence 'results')"
    )
    if ($Grep) { $arguments += @('--grep', $Grep) }
    $arguments += $Spec

    "Preview origin http://127.0.0.1:$($settings.PLAYWRIGHT_PORT)" | Tee-Object -FilePath $log
    & {
        $ErrorActionPreference = 'Continue'
        & bun @arguments 2>&1 | ForEach-Object {
            if ($_ -is [Management.Automation.ErrorRecord]) { [string]$_.TargetObject }
            else { $_ }
        } | Tee-Object -FilePath $log -Append
    }
    if ($LASTEXITCODE -ne 0) { throw "Browser verification exited $LASTEXITCODE." }

    $report = Get-Content -Raw -LiteralPath $settings.PLAYWRIGHT_JSON_OUTPUT_FILE | ConvertFrom-Json
    if ($report.stats.expected -lt 1 -or $report.stats.unexpected -or $report.stats.flaky) {
        throw 'Browser verification needs at least one passing case and zero failed or flaky cases.'
    }
    if (!(Test-Path -LiteralPath (Join-Path $settings.PLAYWRIGHT_HTML_OUTPUT_DIR 'index.html') -PathType Leaf)) {
        throw 'The Playwright HTML report is missing.'
    }
    "Passed $($report.stats.expected) cases, skipped $($report.stats.skipped). Evidence: $evidence"
} catch {
    $_.Exception.Message | Out-File -LiteralPath $log -Append
    throw "Verification failed. Evidence: $evidence. $($_.Exception.Message)"
} finally {
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name])
    }
    Pop-Location
}
