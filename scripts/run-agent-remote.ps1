param(
    [string]$Server = "wss://rsb-relay.onrender.com/ws"
)

$ErrorActionPreference = "Stop"

$agentPath = Join-Path $PSScriptRoot "rsb-agent.exe"
if (-not (Test-Path -LiteralPath $agentPath -PathType Leaf)) {
    throw "Copy rsb-agent.exe into this folder before running the support launcher."
}

$computerName = $env:COMPUTERNAME
$consent = Read-Host "Connect $computerName to Gray Remote support at $Server? (y/N)"
if ($consent -notmatch "^(y|yes)$") {
    Write-Host "Cancelled. No connection was started."
    exit 0
}

$stateDirectory = Join-Path $env:LOCALAPPDATA "GrayRemoteSupport"
New-Item -ItemType Directory -Path $stateDirectory -Force | Out-Null

$sessionPath = Join-Path $stateDirectory "session.id"
$pidPath = Join-Path $stateDirectory "agent-$computerName.pid"
$sessionId = if (Test-Path -LiteralPath $sessionPath -PathType Leaf) {
    (Get-Content -LiteralPath $sessionPath -Raw).Trim()
} else {
    "$computerName-$([guid]::NewGuid().ToString('N'))"
}
if (-not $sessionId) {
    throw "The saved session ID is empty: $sessionPath"
}
Set-Content -LiteralPath $sessionPath -Value $sessionId -Encoding ASCII

if (Test-Path -LiteralPath $pidPath -PathType Leaf) {
    $existingPid = [int](Get-Content -LiteralPath $pidPath -Raw).Trim()
    $existingProcess = Get-Process -Id $existingPid -ErrorAction SilentlyContinue
    if ($existingProcess) {
        $existingPath = $existingProcess.Path
        if ($existingPath -and [IO.Path]::GetFullPath($existingPath) -ieq [IO.Path]::GetFullPath($agentPath)) {
            Write-Host "$computerName is already connected (PID $existingPid)."
            exit 0
        }
        throw "PID $existingPid is in use by another process. Refusing to replace its tracking file."
    }
    Remove-Item -LiteralPath $pidPath
}

$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$stdoutPath = Join-Path $stateDirectory "agent-$timestamp.out.log"
$stderrPath = Join-Path $stateDirectory "agent-$timestamp.err.log"
$arguments = @("--server", $Server, "--session", $sessionId, "--name", $computerName)
$process = Start-Process `
    -FilePath $agentPath `
    -ArgumentList $arguments `
    -WorkingDirectory $PSScriptRoot `
    -WindowStyle Minimized `
    -RedirectStandardOutput $stdoutPath `
    -RedirectStandardError $stderrPath `
    -PassThru

Set-Content -LiteralPath $pidPath -Value $process.Id -Encoding ASCII
Write-Host "Started Gray Remote support for $computerName (PID $($process.Id))."
Write-Host "The agent window is minimized, not hidden. The dashboard should list this PC after it connects."
Write-Host "To stop it, run .\stop-agent-remote.ps1 from this folder."
Write-Host "Logs: $stateDirectory"
