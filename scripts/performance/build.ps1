param(
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9][a-z0-9:._/-]+$')][string]$Tag,
    [switch]$UseCachedRuntime
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path "$PSScriptRoot/../..").Path
Set-Location $repoRoot
if (!$UseCachedRuntime) {
    docker build -t $Tag .
    if ($LASTEXITCODE) { throw 'The production Dockerfile did not build.' }
    return
}

$artifactRoot = Join-Path $repoRoot '.artifacts/performance'
$cargoRegistry = Join-Path $env:USERPROFILE '.cargo/registry'
$cargoGit = Join-Path $env:USERPROFILE '.cargo/git'
if (!(Test-Path -LiteralPath $cargoRegistry) -or !(Test-Path -LiteralPath $cargoGit)) { throw 'Run cargo fetch --locked --manifest-path rust-sync/Cargo.toml on the host first.' }
$stageName = 'image-' + [guid]::NewGuid().ToString('N')
$stagePath = Join-Path $artifactRoot $stageName
New-Item -ItemType Directory -Path $stagePath | Out-Null
bun run typecheck
if ($LASTEXITCODE) { throw 'The frontend typecheck failed.' }
bun x --no-install vite build --outDir "$stagePath/dist"
if ($LASTEXITCODE) { throw 'The frontend build failed.' }
node scripts/precompress-assets.mjs "$stagePath/dist"
if ($LASTEXITCODE) { throw 'Asset precompression failed.' }
$buildContainerArgs = @(
    'run', '--rm', '--network', 'none',
    '--mount', "type=bind,source=$repoRoot,target=/source",
    '--mount', "type=bind,source=$cargoRegistry,target=/usr/local/cargo/registry",
    '--mount', "type=bind,source=$cargoGit,target=/usr/local/cargo/git",
    '--mount', 'type=volume,source=ashbal-perf-rust-target,target=/target',
    '-e', 'CARGO_TARGET_DIR=/target', '-e', "ASHBAL_STAGE=/source/.artifacts/performance/$stageName",
    'rust:1.95-bookworm', 'sh', '-ec',
    'cargo build --release --locked --offline --manifest-path /source/rust-sync/Cargo.toml; cp /target/release/ashbal-workspace-relay "$ASHBAL_STAGE/ashbal-web"'
)
docker @buildContainerArgs
if ($LASTEXITCODE) { throw 'The offline Rust release build failed.' }

@'
FROM debian:bookworm-slim
WORKDIR /app
ENV MALLOC_MMAP_THRESHOLD_=131072 MALLOC_ARENA_MAX=4
ENV NODE_ENV=production ASSET_DIR=/app/dist PORT=3000
COPY dist ./dist
COPY --chmod=755 ashbal-web /usr/local/bin/ashbal-web
USER 65532:65532
CMD ["ashbal-web"]
'@ | Set-Content -Encoding Ascii -LiteralPath "$stagePath/Dockerfile"
docker build --network none -t $Tag $stagePath
if ($LASTEXITCODE) { throw 'The benchmark Docker image did not build.' }
