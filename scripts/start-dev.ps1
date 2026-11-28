$ErrorActionPreference = 'Stop'

function New-DevSecret {
    $bytes = [byte[]]::new(32)
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($bytes) } finally { $random.Dispose() }
    [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}

Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    New-Item -ItemType Directory -Force .local | Out-Null
    $settings = '.local/ashbal-dev.env'
    $admin = '.local/ashbal-dev-admin.json'

    if (-not (Test-Path -LiteralPath $settings)) {
        @(
            "ASHBAL_DEV_DB_PASSWORD=$(New-DevSecret)"
            "ASHBAL_DEV_AUTH_SECRET=$(New-DevSecret)"
        ) | Set-Content -LiteralPath $settings -Encoding ascii
    }

    docker compose --env-file $settings up -d --build --wait --wait-timeout 300
    if ($LASTEXITCODE) { throw 'The Ashbal development containers failed to start.' }

    $hasAdmin = docker compose --env-file $settings exec -T db psql -X -U ashbal -d ashbal -Atc "SELECT EXISTS (SELECT FROM app_accounts WHERE role = 'administrator');"
    if ($LASTEXITCODE) { throw 'Could not check the local administrator.' }
    if ($hasAdmin -eq 'f') {
        if (-not (Test-Path -LiteralPath $admin)) {
            @{
                name = 'Local Ashbal Admin'
                phone = '+12025550143'
                phoneConfirmed = $true
                password = New-DevSecret
            } | ConvertTo-Json | Set-Content -LiteralPath $admin -Encoding ascii
        }
        if (-not (Test-Path -LiteralPath 'node_modules/tsx')) {
            bun install --frozen-lockfile
            if ($LASTEXITCODE) { throw 'Could not install the local admin CLI dependencies.' }
        }
        $databasePassword = (Get-Content -Raw -LiteralPath $settings | ConvertFrom-StringData).ASHBAL_DEV_DB_PASSWORD
        $previousDatabase = $env:DATABASE_URL_UNPOOLED
        try {
            $env:DATABASE_URL_UNPOOLED = "postgres://ashbal:${databasePassword}@127.0.0.1:55432/ashbal"
            node --import tsx scripts/neon-admin.ts account bootstrap $admin
            if ($LASTEXITCODE) { throw 'Could not create the local Ashbal administrator.' }
        } finally {
            $env:DATABASE_URL_UNPOOLED = $previousDatabase
        }
    }

    Write-Output 'Ashbal is running at http://127.0.0.1:5173'
    if (Test-Path -LiteralPath $admin) {
        Write-Output "Local administrator credentials are in $admin"
    }
} finally {
    Pop-Location
}
