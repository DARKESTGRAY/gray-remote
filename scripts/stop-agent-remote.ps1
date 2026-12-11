$ErrorActionPreference = "Stop"

$agentPath = Join-Path $PSScriptRoot "rsb-agent.exe"
if (-not (Test-Path -LiteralPath $agentPath -PathType Leaf)) {
    throw "rsb-agent.exe must be in this folder so the stop script can verify the process."
}

$pidPath = Join-Path (Join-Path $env:LOCALAPPDATA "GrayRemoteSupport") "agent-$env:COMPUTERNAME.pid"
if (-not (Test-Path -LiteralPath $pidPath -PathType Leaf)) {
    Write-Host "No tracked Gray Remote agent process was found."
    exit 0
}

$agentPid = [int](Get-Content -LiteralPath $pidPath -Raw).Trim()
$process = Get-Process -Id $agentPid -ErrorAction SilentlyContinue
if (-not $process) {
    Remove-Item -LiteralPath $pidPath
    Write-Host "The agent is already stopped."
    exit 0
}

$processPath = $process.Path
if (-not $processPath -or [IO.Path]::GetFullPath($processPath) -ine [IO.Path]::GetFullPath($agentPath)) {
    throw "PID $agentPid does not match this folder's rsb-agent.exe. Refusing to stop it."
}

Stop-Process -Id $agentPid
Remove-Item -LiteralPath $pidPath
Write-Host "Stopped Gray Remote support on $env:COMPUTERNAME."
