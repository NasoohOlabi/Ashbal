param(
    [Parameter(Mandatory)][string]$Image,
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+$')][string]$Label,
    [Parameter(Mandatory)][ValidateSet('hplus', 'hplus-warm', 'hplus-admin', 'hplus-dashboard', 'lan', 'lan-preparation', 'stress', 'audit', 'offline', 'qr-stations', 'hotspot')][string]$Mode,
    [ValidateSet('small', 'large')][string]$Fixture = 'small',
    [string[]]$Migrations = @(),
    [switch]$ReclaimEvents,
    [switch]$IsolateDatabase,
    [int]$AppPort = 48617,
    [int]$ProxyPort = 48618,
    [ValidatePattern('^ashbal-perf(?:-[a-z0-9-]+)?$')][string]$ResourcePrefix = 'ashbal-perf',
    [string]$PasswordPath = '.artifacts/performance/fixture-password.local',
    [string]$SourceRoot,
    [ValidateSet('cloud','peers')][string]$Variant = 'peers',
    [ValidateSet('smoke','full')][string]$Profile = 'full'
)

$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path "$PSScriptRoot/../..").Path
if (!$SourceRoot) { $SourceRoot = (Get-Location).Path }
if ($Mode -in @('audit', 'offline', 'qr-stations', 'hotspot')) { $IsolateDatabase = $true }
if ($Mode -eq 'hotspot') {
    $Fixture = if ($Profile -eq 'full') { 'large' } else { 'small' }
    if (Test-Path -LiteralPath ".artifacts/performance/$Label-hotspot.json") { throw "Hotspot sample exists: $Label" }
}
if ($Mode -eq 'qr-stations') { $Fixture = 'large' }
$templateDatabase = "$ResourcePrefix-db"
$labDatabase = if ($IsolateDatabase) { "$ResourcePrefix-run-db" } else { $templateDatabase }
$labWeb = "$ResourcePrefix-web"
$copy = 'ashbal_run_' + [guid]::NewGuid().ToString('N')
$template = if ($Fixture -eq 'small') { 'ashbal_perf_small' } else { 'ashbal_perf' }

function Invoke-LabDocker {
    & docker @args
    if ($LASTEXITCODE) { throw "Docker command failed ($LASTEXITCODE): $($args[0])" }
}

if (!(Test-Path -LiteralPath $PasswordPath)) {
    throw 'Prepare the synthetic fixture and its password file first.'
}

if (docker ps -a --filter "name=^/$labWeb$" --format '{{.Names}}') {
    throw "Stop the previous task-owned $labWeb container before starting a repeat."
}

$launchKey = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$ownsDatabase = $false
$ownsWeb = $false
$oldPassword = $env:ASHBAL_PERF_PASSWORD
$oldWeb = $env:ASHBAL_PERF_WEB
$oldDb = $env:ASHBAL_PERF_DB
$dumpPath = ".artifacts/performance/$Label-fixture.dump"
$containerDump = "/tmp/$copy.dump"
try {
    if ($IsolateDatabase) {
        Invoke-LabDocker run --detach --rm --label "ashbal.performance.owner=$ResourcePrefix" --name $labDatabase --network "$ResourcePrefix-lab" --cpus 1.0 --memory 512m `
            -e 'POSTGRES_HOST_AUTH_METHOD=trust' -e "POSTGRES_DB=$copy" postgres:17
        $ownsDatabase = $true
        for ($attempt = 0; $attempt -lt 30; $attempt++) {
            docker exec $labDatabase pg_isready -h 127.0.0.1 -U postgres -d $copy -q
            if (!$LASTEXITCODE) { break }
            Start-Sleep -Seconds 1
        }
        if ($LASTEXITCODE) { throw 'The isolated database did not start.' }
        try {
            Invoke-LabDocker exec $templateDatabase pg_dump -U postgres -Fc -f $containerDump $template
            Invoke-LabDocker cp "${templateDatabase}:$containerDump" $dumpPath
        } finally {
            Invoke-LabDocker exec $templateDatabase rm -f $containerDump
        }
        Invoke-LabDocker cp $dumpPath "${labDatabase}:$containerDump"
        Invoke-LabDocker exec $labDatabase pg_restore -U postgres -d $copy --exit-on-error $containerDump
    } else {
        Invoke-LabDocker exec $labDatabase createdb -U postgres -T $template $copy
        $ownsDatabase = $true
    }
    foreach ($migration in $Migrations) {
        Invoke-LabDocker cp (Resolve-Path -LiteralPath $migration).Path "$($labDatabase):/tmp/ashbal-run-migration.sql"
        Invoke-LabDocker exec $labDatabase psql -U postgres -d $copy -v ON_ERROR_STOP=1 -q -f /tmp/ashbal-run-migration.sql
    }
    if ($ReclaimEvents) {
        Invoke-LabDocker exec $labDatabase psql -U postgres -d $copy -v ON_ERROR_STOP=1 -q -c 'VACUUM (FULL, ANALYZE) public.events'
    }
    $runArgs = @(
        'run', '--detach', '--rm', '--label', "ashbal.performance.owner=$ResourcePrefix", '--name', $labWeb, '--network', "$ResourcePrefix-lab",
        '--cpus', '1.0', '--memory', '512m', '-p', "127.0.0.1:$($AppPort):3000",
        '-e', "DATABASE_URL=postgres://postgres@$($labDatabase):5432/$copy",
        '-e', "BETTER_AUTH_URL=http://127.0.0.1:$ProxyPort",
        '-e', "BETTER_AUTH_SECRET=$launchKey", $Image
    )
    Invoke-LabDocker @runArgs
    $ownsWeb = $true
    curl.exe --retry 10 --retry-delay 1 --retry-all-errors -fsS "http://127.0.0.1:$AppPort/health"
    if ($LASTEXITCODE) { throw 'The application failed its local Docker health check.' }
    $env:ASHBAL_PERF_PASSWORD = (Get-Content -Raw -LiteralPath $PasswordPath).Trim()
    $env:ASHBAL_PERF_WEB = $labWeb
    $env:ASHBAL_PERF_DB = $labDatabase
    if ($Mode -eq 'stress') {
        node (Join-Path $SourceRoot 'scripts/performance/stress.mjs') $Label $ProxyPort $AppPort
    } elseif ($Mode -eq 'audit') {
        node (Join-Path $SourceRoot 'scripts/performance/audit.mjs') $Label $ProxyPort $AppPort
    } elseif ($Mode -eq 'offline') {
        node (Join-Path $SourceRoot 'scripts/performance/offline.mjs') $Label $ProxyPort $AppPort $Fixture
    } elseif ($Mode -eq 'hotspot') {
        node (Join-Path $SourceRoot 'scripts/performance/hotspot.mjs') $Label $ProxyPort $AppPort $copy $Variant $Profile
    } elseif ($Mode -eq 'qr-stations') {
        node (Join-Path $SourceRoot 'scripts/performance/qr-stations.mjs') $Label $ProxyPort $AppPort $copy
    } else {
        node (Join-Path $SourceRoot 'scripts/performance/journey.mjs') $Label $Mode $ProxyPort $AppPort
    }
    if ($LASTEXITCODE) { throw "Benchmark $Label failed ($LASTEXITCODE)." }
} finally {
    $env:ASHBAL_PERF_PASSWORD = $oldPassword
    $env:ASHBAL_PERF_WEB = $oldWeb
    $env:ASHBAL_PERF_DB = $oldDb
    try {
        if ($ownsWeb -and (docker ps --filter "name=^/$labWeb$" --format '{{.Names}}')) {
            Invoke-LabDocker stop $labWeb
        }
    } finally {
        if ($ownsDatabase) {
            if ($IsolateDatabase) { Invoke-LabDocker stop $labDatabase }
            else { Invoke-LabDocker exec $labDatabase dropdb -U postgres $copy }
        }
        if (Test-Path -LiteralPath $dumpPath) { Remove-Item -LiteralPath $dumpPath }
    }
}
