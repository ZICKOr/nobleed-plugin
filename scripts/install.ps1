# NoBleed one-line installer (run: irm https://raw.githubusercontent.com/ZICKOr/nobleed-plugin/main/scripts/install.ps1 | iex)
# Requires Node.js v22.13+. Installs to %USERPROFILE%\.nobleed\nobleed, builds, then installs into all detected agents.

$ErrorActionPreference = 'Stop'
$Repo  = 'https://github.com/ZICKOr/nobleed-plugin.git'
$Home  = "$env:USERPROFILE\.nobleed"
$Dir   = "$Home\nobleed"

function Fail($m) { Write-Host "[nobleed] $m" -ForegroundColor Red; exit 1 }

# --- preflight ---------------------------------------------------------------
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Fail "Node.js not found. Install v22.13+ (https://nodejs.org) and re-run." }
$nodeVer = ([version] (node --version | ForEach-Object { $_ -replace '^v','' } -replace '[^0-9.].*$',''))
if ($nodeVer -lt [version]'22.13.0') { Fail "Node $nodeVer too old (need 22.13+)." }

# --- fetch / update source ---------------------------------------------------
if (Test-Path "$Dir\.git") {
    Write-Host "[nobleed] updating existing install in $Dir ..."
    git -C $Dir pull --ff-only 2>$null
    if ($LASTEXITCODE -ne 0) { Fail "git pull failed; re-run or delete $Dir." }
} else {
    Write-Host "[nobleed] cloning $Repo -> $Dir ..."
    New-Item -ItemType Directory -Force -Path $Home | Out-Null
    git clone --depth 1 $Repo $Dir 2>$null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[nobleed] git unavailable — downloading zip ..."
        $zip = "$Home\nobleed.zip"
        Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/ZICKOr/nobleed-plugin/archive/refs/heads/main.zip" -OutFile $zip
        Expand-Archive -Force -Path $zip -DestinationPath "$Home\extract"
        if (Test-Path $Dir) { Remove-Item $Dir -Recurse -Force }
        Move-Item "$Home\extract\nobleed-plugin-main" $Dir
        Remove-Item "$Home\extract", $zip -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# --- build -------------------------------------------------------------------
Write-Host "[nobleed] npm install + build ..."
Push-Location $Dir
npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Pop-Location; Fail "npm install failed." }
npm run build
if ($LASTEXITCODE -ne 0) { Pop-Location; Fail "build failed." }

# --- install into detected agents ---------------------------------------------
Write-Host "[nobleed] installing into all detected agents ..."
node .\dist\index.js install all
if ($LASTEXITCODE -ne 0) { Pop-Location; Fail "agent install reported errors." }
Pop-Location

Write-Host ""
Write-Host "NoBleed installed. CLI:  node '$Dir\dist\index.js' (<command>)" -ForegroundColor Green
Write-Host "Commands: facts status | stats | setup | uninstall all" -ForegroundColor Green
