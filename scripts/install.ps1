# NoBleed one-line installer (run: irm https://raw.githubusercontent.com/ZICKOr/nobleed-plugin/main/scripts/install.ps1 | iex)
# Requires Node.js v22.13+. Installs to %USERPROFILE%\.nobleed\nobleed, builds, then installs into all detected agents.

$ErrorActionPreference = 'Stop'
# Run native commands safely: under EAP=Stop, native stderr would terminate the
# script, so temporarily Continue, capture combined output, filter ErrorRecords,
# and read the real exit code. Returns exit code; -Quiet hides native output.
function Run([string]$exe, [string[]]$cmdArgs, [string]$workdir, [switch]$Quiet) {
    $orig = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    Push-Location $workdir
    try {
        $out = & $exe @cmdArgs 2>&1 | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] }
        $code = $LASTEXITCODE
    } finally { Pop-Location; $ErrorActionPreference = $orig }
    $script:LastNative = @($out)
    if (-not $Quiet) { $out | ForEach-Object { Write-Host ("  " + $_) } }
    $code
}
$Repo  = 'https://github.com/ZICKOr/nobleed-plugin.git'
$NobleedHome = "$env:USERPROFILE\.nobleed"
$Dir   = "$NobleedHome\nobleed"

function Fail([string]$m) {
    if ($script:LastNative) {
        Write-Host "---- last native output ----" -ForegroundColor Yellow
        $script:LastNative | ForEach-Object { Write-Host ("  " + $_) }
        Write-Host "---------------------------" -ForegroundColor Yellow
    }
    throw "[nobleed] $m"
}

# --- preflight ---------------------------------------------------------------
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Fail "Node.js not found. Install v22.13+ (https://nodejs.org) and re-run." }
$nodeVer = [version]( ((node --version) -join '') -replace '^v' -replace '[^0-9.]' )
if ($nodeVer -lt [version]'22.13.0') { Fail "Node $nodeVer too old (need 22.13+)." }

# --- fetch / update source ---------------------------------------------------
if (Test-Path "$Dir\.git") {
    Write-Host "[nobleed] updating existing install in $Dir ..."
    if ((Run 'git' @('-C', $Dir, 'pull', '--ff-only') $NobleedHome -Quiet) -ne 0) { Fail "git pull failed; re-run or delete $Dir." }
} else {
    Write-Host "[nobleed] cloning $Repo -> $Dir ..."
    New-Item -ItemType Directory -Force -Path $NobleedHome | Out-Null
    if ((Run 'git' @('clone', '--depth', '1', $Repo, $Dir) $NobleedHome -Quiet) -ne 0) {
        Write-Host "[nobleed] git unavailable - downloading zip ..."
        $zip = "$NobleedHome\nobleed.zip"
        Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/ZICKOr/nobleed-plugin/archive/refs/heads/main.zip" -OutFile $zip
        Expand-Archive -Force -Path $zip -DestinationPath "$NobleedHome\extract"
        if (Test-Path $Dir) { Remove-Item $Dir -Recurse -Force }
        Move-Item "$NobleedHome\extract\nobleed-plugin-main" $Dir
        Remove-Item "$NobleedHome\extract", $zip -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# --- build -------------------------------------------------------------------
Write-Host "[nobleed] npm install + build ..."
if ((Run 'npm' @('install', '--no-audit', '--no-fund') $Dir -Quiet) -ne 0) { Fail "npm install failed." }
if ((Run 'npm' @('run', 'build') $Dir -Quiet) -ne 0) { Fail "build failed." }

# --- install into detected agents ---------------------------------------------
Write-Host "[nobleed] installing into all detected agents ..."
if ((Run 'node' @('.\dist\index.js', 'install', 'all') $Dir -Quiet) -ne 0) { Fail "agent install reported errors." }

Write-Host ""
Write-Host "NoBleed installed. CLI:  node '$Dir\dist\index.js' (<command>)" -ForegroundColor Green
Write-Host "Commands: facts status | stats | setup | uninstall all" -ForegroundColor Green
