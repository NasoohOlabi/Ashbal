param(
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9]+(?:-[a-z0-9]+)*$')][string]$Label,
    [ValidatePattern('^[a-z0-9]+(?:-[a-z0-9]+)*$')][string]$Baseline,
    [ValidateSet('full', 'smoke')][string]$Profile = 'full',
    [string]$HarnessBase = 'node:24-bookworm',
    [ValidatePattern('^[a-z0-9][a-z0-9:._/-]+$')][string]$HotspotImage,
    [ValidateRange(1,10)][int]$Samples = 2
)
$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path "$PSScriptRoot/../..").Path
$root = (Get-Location).Path
$artifacts = Join-Path $root '.artifacts/performance'
New-Item -ItemType Directory -Force $artifacts | Out-Null
$manifestPath = Join-Path $artifacts "$Label-benchmark.json"
if (Test-Path $manifestPath) { throw "Label already exists: $Label" }
if ($Baseline -and !(Test-Path (Join-Path $artifacts "$Baseline-benchmark.json"))) { throw "Baseline not found: $Baseline" }
$prefix = 'ashbal-perf-' + [guid]::NewGuid().ToString('N').Substring(0, 12)
$passwordPath = Join-Path $artifacts "$Label-fixture-password.local"
$labDatabase = "$prefix-db"
$labNetwork = "$prefix-lab"
$db = "$prefix-ci-db"
$extract = "$prefix-extract"
function Get-FreePort {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    try { return $listener.LocalEndpoint.Port } finally { $listener.Stop() }
}
$appPort = Get-FreePort
$proxyPort = Get-FreePort
while ($proxyPort -eq $appPort) { $proxyPort = Get-FreePort }
if ($HotspotImage) {
    $imageId = docker image inspect --format '{{.Id}}' $HotspotImage
    if ($LASTEXITCODE -or !$imageId) { throw 'Build the local production image first.' }
    $runs = if ($Profile -eq 'smoke') { 1 } else { $Samples }
    $manifest = [ordered]@{
        protocol = 'ashbal-hotspot-v2'; label = $Label; profile = $Profile; samples = $runs
        imageId = $imageId; commit = (git rev-parse HEAD); dirty = [bool](git status --porcelain)
        node = (node --version); host = [Environment]::OSVersion.VersionString
        workload = (Get-FileHash scripts/performance/hotspot.mjs).Hash
        meter = (Get-FileHash scripts/performance/meter.mjs).Hash
        stages = @(); passed = $false
    }
    function Save-HotspotManifest {
        [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 6))
    }
    if ($Baseline) {
        $previous = Get-Content -Raw -Encoding utf8 -LiteralPath (Join-Path $artifacts "$Baseline-benchmark.json") | ConvertFrom-Json
        foreach ($field in @('profile','protocol','workload','meter','node','host','samples')) {
            if ($previous.$field -ne $manifest[$field]) { throw "Incompatible hotspot baseline field: $field" }
        }
        if (!$previous.passed) { throw 'Baseline did not pass.' }
    }
    Save-HotspotManifest
    try {
        $fixture = [ordered]@{ name = 'fixtures'; status = 'failed' }
        $manifest.stages += $fixture
        & ./scripts/performance/prepare.ps1 -ResourcePrefix $prefix -PasswordPath $passwordPath -SourceRoot $root
        $fixture.status = 'passed'
        Save-HotspotManifest
        for ($i = 1; $i -le $runs; $i++) {
            $variants = @('cloud','peers')
            if ($i % 2 -eq 0) { [array]::Reverse($variants) }
            foreach ($variant in $variants) {
                $sample = "$Label-$variant-$i"
                $stage = [ordered]@{ name = "$variant-$i"; status = 'failed'; report = "$sample-hotspot.json" }
                $manifest.stages += $stage
                Save-HotspotManifest
                & ./scripts/performance/run.ps1 -Mode hotspot -Profile $Profile -Variant $variant -Label $sample -Image $imageId `
                    -AppPort $appPort -ProxyPort $proxyPort -ResourcePrefix $prefix -PasswordPath $passwordPath -SourceRoot $root
                $stage.status = 'passed'
                Save-HotspotManifest
            }
        }
        $manifest.passed = $true
    } finally {
        Save-HotspotManifest
        if (docker ps -aq --filter "name=^/$labDatabase$" --filter "label=ashbal.performance.owner=$prefix") { docker stop $labDatabase }
        if (docker network ls -q --filter "name=^$labNetwork$" --filter "label=ashbal.performance.owner=$prefix") { docker network rm $labNetwork }
        if (Test-Path -LiteralPath $passwordPath) { Remove-Item -LiteralPath $passwordPath }
        node scripts/performance/hotspot-report.mjs $Label $Baseline
    }
    if ($LASTEXITCODE -or !$manifest.passed) { throw "See $manifestPath" }
    return
}
$network = "$prefix-ci"
$volume = $network + '-deps'
$image = "${prefix}:app"
$harness = "${prefix}:harness"
$rustHarness = "${prefix}:rust"
$pythonHarness = "${prefix}:python"
$snapshot = Join-Path $artifacts ($Label + '-snapshot')
$binary = Join-Path $snapshot '.artifacts/performance/ashbal-web'
New-Item -ItemType Directory -Force (Split-Path $binary) | Out-Null
foreach ($relative in @(git -c core.quotepath=false ls-files --cached --others --exclude-standard | Sort-Object -Unique)) {
    if ($relative -match '(^|/)\.env(?:\.|$)|\.local(?:/|$)|(^|/)\.git/' -or !(Test-Path -LiteralPath $relative -PathType Leaf)) { continue }
    $destination = Join-Path $snapshot $relative
    New-Item -ItemType Directory -Force (Split-Path $destination) | Out-Null
    Copy-Item -LiteralPath $relative -Destination $destination
}
function Get-Fingerprint($Files) {
    $lines = @($Files | Sort-Object FullName | ForEach-Object {
        $relativePath = $_.FullName.Substring($snapshot.Length + 1).Replace('\', '/')
        "$relativePath`:$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash)"
    }) -join "`n"
    $hasher = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($lines))).Replace('-', '').ToLowerInvariant() } finally { $hasher.Dispose() }
}
$fixtureFingerprint = Get-Fingerprint @('scripts/performance/fixture.sql', 'scripts/performance/prepare.ps1' | ForEach-Object { Get-Item -LiteralPath (Join-Path $snapshot $_) })
$schemaFingerprint = Get-Fingerprint @(Get-ChildItem -LiteralPath (Join-Path $snapshot 'railway'), (Join-Path $snapshot 'neon') -Filter '*.sql' | Sort-Object FullName)
$sourceFingerprint = Get-Fingerprint @(Get-ChildItem -LiteralPath $snapshot -File -Recurse)
$workloadPaths = @('scripts/performance/benchmark.ps1', 'scripts/performance/benchmark-harness.Dockerfile', 'scripts/performance/benchmark-rust.Dockerfile', 'scripts/performance/benchmark-python.Dockerfile', 'scripts/performance/run.ps1', 'scripts/performance/prepare.ps1', 'scripts/performance/fixture.sql', 'scripts/performance/journey.mjs', 'scripts/performance/audit.mjs', 'scripts/performance/stress.mjs', 'scripts/performance/meter.mjs', 'scripts/performance/resources.mjs')
$workloadFingerprint = Get-Fingerprint @($workloadPaths | ForEach-Object { Get-Item -LiteralPath (Join-Path $snapshot $_) })
$lockText = [IO.File]::ReadAllText((Join-Path $snapshot 'bun.lock'))
$playwrightMatch = [regex]::Match($lockText, '"@playwright/test@([^" ]+)"')
if (!$playwrightMatch.Success) { throw 'Could not determine Playwright version from bun.lock.' }
$manifest = [ordered]@{
    label = $Label; commit = (git rev-parse HEAD); branch = (git branch --show-current)
    dirty = [bool](git status --porcelain); profile = $Profile; protocol = 'ashbal-benchmark-v1'
    host = [ordered]@{ computer = [Environment]::MachineName; os = [Environment]::OSVersion.VersionString; docker = (docker version --format '{{.Server.Version}}'); resources = (docker info --format '{{.OperatingSystem}};{{.NCPU}};{{.MemTotal}}'); chromium = ('playwright-' + $playwrightMatch.Groups[1].Value + ';revision-unavailable'); wsBlackhole = ($env:ASHBAL_PERF_BLACKHOLE_WS -eq '1'); harnessBase = $HarnessBase }
    fixtureFingerprint = $fixtureFingerprint; schemaFingerprint = $schemaFingerprint; workloadFingerprint = $workloadFingerprint; sourceFingerprint = $sourceFingerprint; stages = @(); disk = $null; log = "$Label-run.log"
}
$planned = @('image', 'harness-image', 'dependencies', 'build', 'verify', 'workspace-sync', 'fixtures', 'sql-fixtures', 'audit', 'hplus', 'source-consistency')
if ($Profile -eq 'full') { $planned += @('e2e', 'rust-parity', 'rust-endpoints', 'agent-fixtures', 'python-image', 'python-fixtures', 'rust-image', 'rust-sync', 'rust-telegram', 'stress', 'hplus-dashboard', 'hplus-warm', 'hplus-admin', 'lan', 'lan-preparation') }
$manifest.stages = @($planned | ForEach-Object { [ordered]@{ name = $_; status = 'skipped'; seconds = 0 } })
function Save-Manifest { [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 8)) }
function Stage([string]$Name, [scriptblock]$Action, [string]$Report = '') {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $status = 'passed'
    try { $global:LASTEXITCODE = 0; & $Action | Out-Host; if ($LASTEXITCODE) { throw "Command exited $LASTEXITCODE" } }
    catch { $status = 'failed'; Write-Warning "$Name failed: $_" }
    $timer.Stop()
    $item = [ordered]@{ name = $Name; status = $status; seconds = [math]::Round($timer.Elapsed.TotalSeconds, 2) }
    if ($Report) { $item.report = $Report }
    $manifest.stages = @($manifest.stages | ForEach-Object { if ($_.name -eq $Name) { $item } else { $_ } })
    Save-Manifest
    return $status -eq 'passed'
}
function Docker-Check { $ErrorActionPreference = 'Continue'; & docker @args 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { Write-Host $_.Exception.Message } else { Write-Host $_ } }; if ($LASTEXITCODE) { throw "Docker failed: $($args[0])" } }
function Harness([string]$Command, [string]$Kind = 'standard') {
    $args = @('run', '--rm', '--network', $network, '--mount', "type=volume,source=$volume,target=/workspace", '-e', "TEST_RAILWAY_DATABASE_URL=postgres://postgres@${db}:5432/notebook_test", '-e', "TEST_STUDENT_NAMES_DATABASE_URL=postgres://postgres@${db}:5432/student_names_test", '-e', "TEST_STUDENT_TRANSFER_DATABASE_URL=postgres://postgres@${db}:5432/postgres", '-e', "TEST_RUST_BROWSER_BINARY=/workspace/.artifacts/performance/ashbal-web")
    if ($Kind -eq 'sync') { $args += @('-e', 'TEST_RUST_SYNC_BINARY=/workspace/.artifacts/performance/ashbal-web') }
    if ($Kind -eq 'web') { $args += @('-e', 'TEST_RUST_WEB_BINARY=/workspace/.artifacts/performance/ashbal-web') }
    $args += @($harness, 'sh', '-ec', $Command)
    Docker-Check @args
}
$workload = @{
    Image = $image; IsolateDatabase = $true; ResourcePrefix = $prefix; PasswordPath = $passwordPath
    AppPort = $appPort; ProxyPort = $proxyPort; SourceRoot = $snapshot
}
Save-Manifest
Start-Transcript -Path (Join-Path $artifacts "$Label-run.log") | Out-Null
$ownsLab = $false
$ownsNetwork = $false
$ownsVolume = $false
$ownsDb = $false
try {
    $built = Stage 'image' { Docker-Check build -t $image $snapshot }
    $harnessBuilt = Stage 'harness-image' { Docker-Check build --build-arg "HARNESS_BASE=$HarnessBase" -f (Join-Path $snapshot 'scripts/performance/benchmark-harness.Dockerfile') -t $harness $snapshot }
    if ($harnessBuilt) { $manifest.host.chromium = docker run --rm --network none $harness node -e "const b=require('/benchmark-deps/node_modules/playwright-core/browsers.json').browsers.find(x=>x.name==='chromium'); process.stdout.write('playwright-'+require('/benchmark-deps/node_modules/playwright-core/package.json').version+';chromium-'+b.revision)"; Save-Manifest }
    if ($built -and $harnessBuilt) {
        Docker-Check network create --internal $network
        $ownsNetwork = $true
        Docker-Check volume create $volume
        $ownsVolume = $true
        Docker-Check run -d --rm --name $db --network $network -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=notebook_test postgres:17
        $ownsDb = $true
        $ready = $false
        for ($i = 0; $i -lt 40; $i++) { docker exec $db pg_isready -h 127.0.0.1 -U postgres -q; if (!$LASTEXITCODE) { $ready = $true; break }; Start-Sleep -Seconds 1 }
        if (!$ready) { throw 'Benchmark database did not start.' }
        foreach ($file in @(Get-ChildItem (Join-Path $snapshot 'railway') -Filter '*.sql' | Sort-Object Name) + @(Get-ChildItem (Join-Path $snapshot 'neon') -Filter '*.sql' | Sort-Object Name)) {
            Docker-Check cp $file.FullName "${db}:/tmp/migration.sql"
            Docker-Check exec $db psql -U postgres -d notebook_test -v ON_ERROR_STOP=1 -q -f /tmp/migration.sql
        }
        Docker-Check exec $db createdb -U postgres student_names_test
        Docker-Check create --name $extract $image
        try { Docker-Check cp "${extract}:/usr/local/bin/ashbal-web" $binary } finally { docker rm $extract | Out-Null }
        # Copy the image's Linux dependencies into an isolated volume.
        $install = Stage 'dependencies' { Docker-Check run --rm --mount "type=bind,source=$snapshot,target=/source,readonly" --mount "type=volume,source=$volume,target=/workspace" --network none $harness sh -ec 'cp -a /source/. /workspace/ && cp -a /benchmark-deps/node_modules /workspace/' }
        if ($install) {
            $null = Stage 'build' { Harness 'bun run build' }
            if ($Profile -eq 'full') {
                $null = Stage 'verify' { Harness 'bun run verify' }
                $null = Stage 'e2e' { Harness 'set +e; bun run verify:ui --trace=off; result=$?; mkdir -p .artifacts/benchmark-e2e; cp -a .artifacts/playwright-report .artifacts/test-results .artifacts/benchmark-e2e/ 2>/dev/null; exit $result' }
                $null = Stage 'rust-parity' { Harness 'bun run test tests/rust-backend-parity.test.ts tests/sync-transport.test.ts' 'sync' }
                $null = Stage 'rust-endpoints' { Harness 'bun run test tests/oauth-runtime-parity.test.ts tests/mcp-integration.test.ts tests/telegram-integration.test.ts tests/telegram-phone-integration.test.ts tests/invitations-integration.test.ts tests/device-accounts-integration.test.ts tests/admin-password-reset.test.ts' 'web' }
                $null = Stage 'agent-fixtures' { Harness 'bun run agent:lab --json' }
                $pythonBuilt = Stage 'python-image' { Docker-Check build -f (Join-Path $snapshot 'scripts/performance/benchmark-python.Dockerfile') -t $pythonHarness $snapshot }
                if ($pythonBuilt) { $null = Stage 'python-fixtures' { Docker-Check run --rm --network $network --mount "type=volume,source=$volume,target=/workspace" $pythonHarness sh -ec 'ruff check . && ruff format --check . && python -m unittest discover -s tests -p ''test_*.py''' } }
                $rustBuilt = Stage 'rust-image' { Docker-Check build -f (Join-Path $snapshot 'scripts/performance/benchmark-rust.Dockerfile') -t $rustHarness $snapshot }
                if ($rustBuilt) { foreach ($crate in @('rust-sync', 'rust-telegram')) { $null = Stage $crate { Docker-Check run --rm --network $network --mount "type=volume,source=$volume,target=/workspace" -e "TEST_RAILWAY_DATABASE_URL=postgres://postgres@${db}:5432/notebook_test" $rustHarness cargo test --offline --locked --manifest-path "$crate/Cargo.toml" } } }
            } else { $null = Stage 'verify' { Harness 'bun run test tests/sync-transport.test.ts' 'sync' } }
            $null = Stage 'workspace-sync' { Harness 'bun run build && (set +e; bun x --no-install playwright test e2e/workspace-sync.spec.ts --project=chromium --trace=off; result=$?; mkdir -p .artifacts/benchmark-workspace-sync; cp -a .artifacts/playwright-report .artifacts/test-results .artifacts/benchmark-workspace-sync/ 2>/dev/null; exit $result)' }
        }
    }
    if ($built) {
        $ownsLab = $true
        $prepared = Stage 'fixtures' { & ./scripts/performance/prepare.ps1 -ResourcePrefix $prefix -PasswordPath $passwordPath -SourceRoot $snapshot }
        if ($prepared) {
            $null = Stage 'sql-fixtures' { Docker-Check exec $labDatabase createdb -U postgres compact_test; Docker-Check cp (Join-Path $snapshot 'tests') "${labDatabase}:/tmp/tests"; Docker-Check cp (Join-Path $snapshot 'neon') "${labDatabase}:/tmp/neon"; Docker-Check exec $labDatabase psql -U postgres -d compact_test -v ON_ERROR_STOP=1 -f /tmp/tests/compact-attendance.sql }
            $null = Stage 'audit' { & ./scripts/performance/run.ps1 @workload -Label "$Label-audit" -Mode audit } "$Label-audit-audit.json"
            $null = Stage 'hplus' { & ./scripts/performance/run.ps1 @workload -Label "$Label-hplus" -Mode hplus } "$Label-hplus-hplus.json"
            $journeyPath = Join-Path $artifacts "$Label-hplus-hplus.json"
            if (Test-Path -LiteralPath $journeyPath) {
                $manifest.host.workloadChromium = (Get-Content -Raw -LiteralPath $journeyPath | ConvertFrom-Json).browser
                Save-Manifest
            }
            if ($Profile -eq 'full') {
                $null = Stage 'stress' { & ./scripts/performance/run.ps1 @workload -Label "$Label-stress" -Mode stress -Fixture large } "$Label-stress-stress.json"
                $null = Stage 'hplus-dashboard' { & ./scripts/performance/run.ps1 @workload -Label "$Label-dashboard" -Mode hplus-dashboard -Fixture large } "$Label-dashboard-hplus-dashboard.json"
                foreach ($mode in @('hplus-warm', 'hplus-admin', 'lan', 'lan-preparation')) {
                    $fixture = if ($mode -eq 'lan-preparation') { 'large' } else { 'small' }
                    $null = Stage $mode { & ./scripts/performance/run.ps1 @workload -Label "$Label-$mode" -Mode $mode -Fixture $fixture } "$Label-$mode-$mode.json"
                }
            }
            $dbBytes = docker exec $labDatabase psql -U postgres -d ashbal_perf -At -c 'SELECT pg_database_size(current_database())'
            $walBytes = docker exec $labDatabase sh -c 'du -sb /var/lib/postgresql/data/pg_wal | cut -f1'
            if ($dbBytes -match '^\d+$' -and $walBytes -match '^\d+$') { $manifest.disk = @{ dbBytes = [long]$dbBytes; walBytes = [long]$walBytes; imageBytes = [long](docker image inspect $image --format '{{.Size}}') } }
        }
    }
} catch {
    $manifest.stages += @{ name = 'orchestration'; status = 'failed'; seconds = 0; error = $_.Exception.Message }
    Write-Warning $_
} finally {
    $null = Stage 'source-consistency' {
        foreach ($file in @(Get-ChildItem -LiteralPath $snapshot -File -Recurse | Where-Object { $_.FullName -notlike (Join-Path $snapshot '.artifacts/*') })) {
            $relativePath = $file.FullName.Substring($snapshot.Length + 1)
            $currentPath = Join-Path $root $relativePath
            if (!(Test-Path -LiteralPath $currentPath -PathType Leaf) -or (Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $currentPath).Hash) { throw "Working tree changed during benchmark: $relativePath" }
        }
    }
    try {
        if ($ownsLab) {
            foreach ($ownedName in @(docker ps -a --filter "label=ashbal.performance.owner=$prefix" --format '{{.Names}}')) {
                Docker-Check rm -fv $ownedName
            }
            if (docker network ls --filter "label=ashbal.performance.owner=$prefix" --filter "name=^$labNetwork$" --format '{{.Name}}') {
                Docker-Check network rm $labNetwork
            }
            if (Test-Path -LiteralPath $passwordPath) { Remove-Item -LiteralPath $passwordPath }
        }
        if ($ownsDb) { Docker-Check stop $db }
        if ($ownsNetwork) { Docker-Check network rm $network }
        if ($ownsVolume) {
            try {
                Docker-Check run --rm --network none --mount "type=volume,source=$volume,target=/workspace" `
                    --mount "type=bind,source=$snapshot,target=/output" $harness sh -ec `
                    'mkdir -p /output/.artifacts; if [ -d /workspace/.artifacts ]; then cp -a /workspace/.artifacts/. /output/.artifacts/; fi'
            } finally { Docker-Check volume rm $volume }
        }
        if (Test-Path -LiteralPath $binary) { Remove-Item -LiteralPath $binary }
        $savedTests = Join-Path $snapshot '.artifacts'
        if (Test-Path -LiteralPath $savedTests) {
            Copy-Item -Recurse -Force -LiteralPath $savedTests -Destination (Join-Path $artifacts "$Label-test-artifacts")
        }
        $resolvedSnapshot = (Resolve-Path -LiteralPath $snapshot).Path
        $resolvedRoot = (Resolve-Path -LiteralPath $artifacts).Path.TrimEnd([IO.Path]::DirectorySeparatorChar)
        if ($resolvedSnapshot -ne (Join-Path $resolvedRoot "$Label-snapshot")) { throw 'Unsafe snapshot path' }
        Remove-Item -Recurse -Force -LiteralPath $resolvedSnapshot
        foreach ($ownedImage in @($image, $harness, $rustHarness, $pythonHarness)) {
            if (docker image ls --filter "reference=$ownedImage" --format '{{.Repository}}:{{.Tag}}') {
                Docker-Check image rm $ownedImage
            }
        }
    } catch {
        $manifest.stages += @{ name = 'cleanup'; status = 'failed'; seconds = 0; error = $_.Exception.Message }
        Write-Warning "Benchmark cleanup failed: $_"
    }
    Save-Manifest
    Stop-Transcript | Out-Null
    if ($Baseline) { node scripts/performance/benchmark-card.mjs $Label $Baseline }
    else { node scripts/performance/benchmark-card.mjs $Label }
    if ($LASTEXITCODE) { throw 'Report generation failed. The raw manifest and logs are still available.' }
}
if (@($manifest.stages | Where-Object status -ne 'passed').Count) { exit 1 }
