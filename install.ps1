$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$repo = 'CoderLivingDeath/opencode-kvasir'
$tmp = Join-Path $env:TEMP ('kvasir-install-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null

try {
    $headers = @{ 'User-Agent' = 'kvasir-installer' }
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -Headers $headers
    $asset = $release.assets | Where-Object { $_.name -like 'opencode-kvasir-*.zip' } | Select-Object -First 1
    if (-not $asset) { $asset = $release.assets | Where-Object { $_.name -like 'opencode-notes-*.zip' } | Select-Object -First 1 }
    if (-not $asset) { throw "The latest release has no Kvasir ZIP asset." }

    $zip = Join-Path $tmp $asset.name
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing
    $pkg = Join-Path $tmp 'pkg'
    Expand-Archive -LiteralPath $zip -DestinationPath $pkg -Force
    $source = Join-Path $pkg 'opencode-kvasir'
    if (-not (Test-Path $source)) { $source = Join-Path $pkg 'opencode-notes' }
    if (-not (Test-Path (Join-Path $source 'plugin.toml'))) { throw "The release archive is missing plugin.toml." }

    $dest = Join-Path $env:APPDATA 'rune-opencode\plugins\opencode-notes'
    $backupRoot = Join-Path $env:LOCALAPPDATA 'Kvasir\backups'
    if (Test-Path $dest) {
        $backup = Join-Path $backupRoot ('plugin-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
        New-Item -ItemType Directory -Path $backup -Force | Out-Null
        Copy-Item -Path (Join-Path $dest '*') -Destination $backup -Recurse -Force
        # Retired icons still count toward Rune's 64-icon limit.
        if (Test-Path (Join-Path $source 'icons')) {
            Get-ChildItem -Path (Join-Path $dest 'icons\*.svg') -File -ErrorAction SilentlyContinue |
                Where-Object { -not (Test-Path (Join-Path $source "icons\$($_.Name)")) } |
                Remove-Item -Force
        }
    }
    New-Item -ItemType Directory -Path $dest -Force | Out-Null
    Copy-Item -Path (Join-Path $source '*') -Destination $dest -Recurse -Force

    $sidecarSource = Join-Path $source 'sidecar'
    $sidecar = Join-Path $env:LOCALAPPDATA 'Kvasir\sidecar'
    if (Test-Path $sidecarSource) {
        New-Item -ItemType Directory -Path $sidecar -Force | Out-Null
        Copy-Item -Path (Join-Path $sidecarSource '*') -Destination $sidecar -Recurse -Force
        [Environment]::SetEnvironmentVariable('NOTES_SIDECAR_DIR', $sidecar, 'User')

        $bun = $null
        foreach ($candidate in @(
            (Join-Path $env:APPDATA 'npm\node_modules\bun\bin\bun.exe'),
            (Join-Path $env:USERPROFILE '.bun\bin\bun.exe')
        )) {
            if (Test-Path $candidate) { $bun = $candidate; break }
        }
        if (-not $bun) {
            $command = Get-Command bun.exe -ErrorAction SilentlyContinue
            if ($command) { $bun = $command.Source }
        }
        if ($bun) {
            [Environment]::SetEnvironmentVariable('NOTES_BUN', $bun, 'User')
            Push-Location $sidecar
            try {
                & $bun install --frozen-lockfile
                if ($LASTEXITCODE -ne 0) { Write-Warning "Bun install returned $LASTEXITCODE. Semantic search may be unavailable." }
            } catch {
                Write-Warning "Bun install failed: $($_.Exception.Message). Semantic search may be unavailable."
            } finally { Pop-Location }
        } else {
            Write-Warning "Bun was not found. Kvasir is installed, but semantic search needs Bun: https://bun.sh"
        }
    }

    Write-Host ""
    Write-Host "Kvasir $($release.tag_name) installed."
    Write-Host "Restart Rune, then enable Kvasir in Settings -> Extensions -> Plugins."
    Write-Host "Plugin:  $dest"
    if (Test-Path $sidecarSource) { Write-Host "Sidecar: $sidecar" }
}
finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
