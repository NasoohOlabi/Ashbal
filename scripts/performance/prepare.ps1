param(
    [int]$ThroughMigration = [int]::MaxValue,
    [ValidatePattern('^ashbal-perf(?:-[a-z0-9-]+)?$')][string]$ResourcePrefix = 'ashbal-perf',
    [string]$PasswordPath = '.artifacts/performance/fixture-password.local',
    [string]$SourceRoot = (Resolve-Path "$PSScriptRoot/../..").Path
)

$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path "$PSScriptRoot/../..").Path
$labDatabase = "$ResourcePrefix-db"
$labNetwork = "$ResourcePrefix-lab"
$fixtures = @(
    @{ name = 'ashbal_perf_small'; students = 48; days = 24 },
    @{ name = 'ashbal_perf'; students = 480; days = 120 }
)

function Invoke-LabDocker {
    & docker @args
    if ($LASTEXITCODE) { throw "Docker command failed ($LASTEXITCODE): $($args[0])" }
}

if (docker ps -a --filter "name=^/$labDatabase$" --format '{{.Names}}') {
    throw "The benchmark database already exists. Reuse the templates or stop $labDatabase first."
}
if (!(docker network ls --filter "name=^$labNetwork$" --format '{{.Name}}')) {
    Invoke-LabDocker network create --label "ashbal.performance.owner=$ResourcePrefix" $labNetwork
}
$runArgs = @(
    'run', '--detach', '--rm', '--label', "ashbal.performance.owner=$ResourcePrefix", '--name', $labDatabase, '--network', $labNetwork,
    '--cpus', '1.0', '--memory', '512m', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17'
)
Invoke-LabDocker @runArgs

for ($attempt = 0; $attempt -lt 30; $attempt++) {
    docker exec $labDatabase pg_isready -h 127.0.0.1 -U postgres -q
    if (!$LASTEXITCODE) { break }
    Start-Sleep -Seconds 1
}
if ($LASTEXITCODE) { throw 'The synthetic PostgreSQL container never became ready.' }

$artifactRoot = '.artifacts/performance'
New-Item -ItemType Directory -Force -Path $artifactRoot | Out-Null
$oldPassword = $env:ASHBAL_PERF_PASSWORD
try {
    $env:ASHBAL_PERF_PASSWORD = [guid]::NewGuid().ToString('N') + 'Perf!'
    $hash = node --input-type=module --eval "import { hashPassword } from 'better-auth/crypto'; console.log(await hashPassword(process.env.ASHBAL_PERF_PASSWORD))"
    if ($LASTEXITCODE -or !$hash) { throw 'Failed to generate a disposable password hash.' }
    Set-Content -NoNewline -LiteralPath $PasswordPath -Value $env:ASHBAL_PERF_PASSWORD
} finally {
    $env:ASHBAL_PERF_PASSWORD = $oldPassword
}

$migrationFiles = @(Get-ChildItem (Join-Path $SourceRoot 'railway') -Filter '*.sql' | Sort-Object Name) +
    @(Get-ChildItem (Join-Path $SourceRoot 'neon') -Filter '*.sql' | Where-Object { [int]$_.BaseName.Split('-')[0] -le $ThroughMigration } | Sort-Object Name)
Invoke-LabDocker cp (Join-Path $SourceRoot 'scripts/performance/fixture.sql') "${labDatabase}:/tmp/ashbal-fixture.sql"
foreach ($fixture in $fixtures) {
    Invoke-LabDocker exec $labDatabase createdb -U postgres $fixture.name
    foreach ($migration in $migrationFiles) {
        Invoke-LabDocker cp $migration.FullName "$($labDatabase):/tmp/ashbal-migration.sql"
        Invoke-LabDocker exec $labDatabase psql -U postgres -d $fixture.name -v ON_ERROR_STOP=1 -q -f /tmp/ashbal-migration.sql
    }
    $seedArgs = @(
        'exec', $labDatabase, 'psql', '-U', 'postgres', '-d', $fixture.name, '-q',
        '-v', "students=$($fixture.students)", '-v', "days=$($fixture.days)",
        '-v', "password_hash=$hash", '-f', '/tmp/ashbal-fixture.sql'
    )
    Invoke-LabDocker @seedArgs
}
