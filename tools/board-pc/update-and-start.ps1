<#
  Updates the extension from the latest GitHub release and then starts Chrome.
  Intended for the autostart of the board PC (see start-board.cmd).

  Chrome loads the unpacked extension directly from <InstallDir>\extension and
  re-reads it from disk on every start. Before Chrome starts, this script asks
  GitHub for the latest release of <Repo>. If the release is newer than the
  installed version (extension\manifest.json), it downloads the release ZIP,
  checks its SHA-256 checksum, and swaps the extension folder. The folder must
  always stay in the same place (the extension ID, and with it the stored
  settings, depends on the path).

  Only newer releases are installed. If anything fails (no network, no
  release, checksum mismatch, invalid ZIP, folder locked), the installed
  extension stays unchanged and Chrome starts anyway.

  For a private repository set the environment variable ODMP_GITHUB_TOKEN to a
  token with read access to the releases of the repository.

  Runs with Windows PowerShell 5.1 (default on Windows 10/11) and PowerShell 7.
#>
param(
    # Folder that contains (or will contain) the "extension" folder loaded by Chrome
    [Parameter(Mandatory = $true)][string]$InstallDir,
    # GitHub repository in the form owner/name
    [Parameter(Mandatory = $true)][string]$Repo,
    # Page that Chrome opens after the update
    [string]$StartUrl = 'https://game.scoliadarts.com/game',
    # Path to the browser; empty = find Chrome automatically
    [string]$Browser = '',
    # Update only, do not start the browser
    [switch]$NoBrowser,
    # GitHub API base URL (only changed for tests)
    [string]$ApiBase = 'https://api.github.com'
)

$ErrorActionPreference = 'Stop'
$logFile = Join-Path $PSScriptRoot 'update-and-start.log'

function Log([string]$msg) {
    $line = '{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $msg
    Write-Host $line
    try { Add-Content -Path $logFile -Value $line -Encoding UTF8 } catch { }
}

# Keep the log small
if ((Test-Path $logFile) -and (Get-Item $logFile).Length -gt 200KB) {
    Get-Content $logFile -Tail 200 | Set-Content $logFile -Encoding UTF8
}

$extDir = Join-Path $InstallDir 'extension'

# Version of the installed extension, or $null if none is installed.
function Get-InstalledVersion {
    $manifest = Join-Path $extDir 'manifest.json'
    if (-not (Test-Path $manifest)) { return $null }
    try {
        return [version][string](Get-Content -Raw -Encoding UTF8 $manifest | ConvertFrom-Json).version
    } catch {
        return $null
    }
}

# Downloads one release asset. With a token the API URL is used (needed for private repos).
function Save-Asset($asset, [string]$dest, [hashtable]$headers) {
    if ($env:ODMP_GITHUB_TOKEN) {
        $h = @{} + $headers
        $h['Accept'] = 'application/octet-stream'
        Invoke-WebRequest -Uri $asset.url -Headers $h -OutFile $dest -UseBasicParsing -TimeoutSec 120
    } else {
        Invoke-WebRequest -Uri $asset.browser_download_url -Headers @{ 'User-Agent' = $headers['User-Agent'] } -OutFile $dest -UseBasicParsing -TimeoutSec 120
    }
}

# --- Update ------------------------------------------------------------------
$tmp = $null
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $headers = @{ 'User-Agent' = 'odmp-dart-bridge-updater'; 'Accept' = 'application/vnd.github+json' }
    if ($env:ODMP_GITHUB_TOKEN) { $headers['Authorization'] = 'Bearer ' + $env:ODMP_GITHUB_TOKEN }

    $rel = Invoke-RestMethod -Uri "$ApiBase/repos/$Repo/releases/latest" -Headers $headers -TimeoutSec 30
    $tag = [string]$rel.tag_name
    if ($tag -notmatch '^v?(\d+\.\d+\.\d+)$') { throw "unexpected release tag '$tag'" }
    $latestText = $Matches[1]
    $latest = [version]$latestText
    $installed = Get-InstalledVersion

    if ($installed -and $latest -le $installed) {
        Log "Extension up to date ($installed)"
    } else {
        $zipName = "odmp-dart-bridge-$latestText.zip"
        $zipAsset = $rel.assets | Where-Object { $_.name -eq $zipName } | Select-Object -First 1
        $shaAsset = $rel.assets | Where-Object { $_.name -eq "$zipName.sha256" } | Select-Object -First 1
        if (-not $zipAsset -or -not $shaAsset) { throw "release $tag has no $zipName or checksum file" }

        $tmp = Join-Path ([IO.Path]::GetTempPath()) ('odmp-update-' + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $tmp | Out-Null
        $zipFile = Join-Path $tmp $zipName
        $shaFile = Join-Path $tmp "$zipName.sha256"
        Save-Asset $zipAsset $zipFile $headers
        Save-Asset $shaAsset $shaFile $headers

        $expected = ((Get-Content -Raw -Encoding UTF8 $shaFile).Trim() -split '\s+')[0].ToLowerInvariant()
        $actual = (Get-FileHash -Algorithm SHA256 -Path $zipFile).Hash.ToLowerInvariant()
        if ($expected -ne $actual) { throw 'checksum mismatch' }

        if (-not (Test-Path $InstallDir)) { New-Item -ItemType Directory -Path $InstallDir | Out-Null }
        $newDir = "$extDir.new"
        $oldDir = "$extDir.old"
        if (Test-Path $newDir) { Remove-Item -Recurse -Force $newDir }
        Expand-Archive -Path $zipFile -DestinationPath $newDir -Force

        # The ZIP must be a complete extension of exactly this version
        foreach ($f in 'manifest.json', 'content.js', 'background.js') {
            if (-not (Test-Path (Join-Path $newDir $f))) { throw "ZIP is missing $f" }
        }
        $zipVersion = [string](Get-Content -Raw -Encoding UTF8 (Join-Path $newDir 'manifest.json') | ConvertFrom-Json).version
        if ($zipVersion -ne $latestText) { throw "ZIP contains version $zipVersion, expected $latestText" }

        # Swap; restore the old folder if the swap fails
        if (Test-Path $oldDir) { Remove-Item -Recurse -Force $oldDir }
        $hadOld = Test-Path $extDir
        try {
            if ($hadOld) { Move-Item -Path $extDir -Destination $oldDir }
            Move-Item -Path $newDir -Destination $extDir
        } catch {
            if ($hadOld -and -not (Test-Path $extDir) -and (Test-Path $oldDir)) { Move-Item -Path $oldDir -Destination $extDir }
            throw
        }
        if (Test-Path $oldDir) { Remove-Item -Recurse -Force $oldDir -ErrorAction SilentlyContinue }

        $from = if ($installed) { [string]$installed } else { 'none' }
        Log "Extension updated $from -> $latestText"
        if (Get-Process chrome -ErrorAction SilentlyContinue) {
            Log 'Note: Chrome is already running, the update only takes effect after restarting Chrome'
        }
    }
} catch {
    Log "Update skipped: $($_.Exception.Message)"
} finally {
    if ($tmp -and (Test-Path $tmp)) { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
}

# --- Start browser -------------------------------------------------------------
if ($NoBrowser) { return }
if (-not $Browser) {
    $candidates = @(
        "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
        "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
    )
    $Browser = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if (-not $Browser) { $Browser = 'chrome' }
}
try {
    Start-Process -FilePath $Browser -ArgumentList $StartUrl
} catch {
    Log "Browser could not be started: $($_.Exception.Message)"
}
