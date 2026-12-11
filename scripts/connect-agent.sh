#!/usr/bin/env bash
set -euo pipefail

SERVER="wss://rsb-relay.onrender.com/ws"
RELEASE_BASE="https://github.com/DARKESTGRAY/gray-remote/releases/latest/download"

case "$(uname -s)" in
  MINGW*|MSYS*) ;;
  *)
    echo "This launcher requires Git Bash on Windows." >&2
    exit 1
    ;;
esac

for command_name in curl.exe powershell.exe cygpath sha256sum; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Required command not found: $command_name" >&2
    exit 1
  fi
done

if [[ -z "${LOCALAPPDATA:-}" || -z "${COMPUTERNAME:-}" ]]; then
  echo "Windows LOCALAPPDATA and COMPUTERNAME environment variables are required." >&2
  exit 1
fi

computer_name="$COMPUTERNAME"
state_dir="$(cygpath -u "$LOCALAPPDATA")/GrayRemoteSupport"
mkdir -p "$state_dir"
agent_path="$state_dir/rsb-agent.exe"
pid_path="$state_dir/agent-$computer_name.pid"

export RSB_AGENT_PATH="$(cygpath -aw "$agent_path")"
export RSB_STATE_DIR="$(cygpath -aw "$state_dir")"
export RSB_PID_PATH="$(cygpath -aw "$pid_path")"
export RSB_NAME="$computer_name"
export RSB_SERVER="$SERVER"

if [[ "${1:-}" == "--stop" ]]; then
  export RSB_MODE="stop"
  powershell.exe -NoProfile -Command '
    $ErrorActionPreference = "Stop"
    if (-not (Test-Path -LiteralPath $env:RSB_PID_PATH -PathType Leaf)) {
      Write-Output "No tracked Gray Remote agent process was found."
      exit 0
    }
    $agentPid = [int](Get-Content -LiteralPath $env:RSB_PID_PATH -Raw).Trim()
    $process = Get-Process -Id $agentPid -ErrorAction SilentlyContinue
    if (-not $process) {
      Remove-Item -LiteralPath $env:RSB_PID_PATH
      Write-Output "The agent is already stopped."
      exit 0
    }
    if (-not $process.Path -or [IO.Path]::GetFullPath($process.Path) -ine [IO.Path]::GetFullPath($env:RSB_AGENT_PATH)) {
      throw "PID $agentPid does not match the Gray Remote agent. Refusing to stop it."
    }
    Stop-Process -Id $agentPid
    Remove-Item -LiteralPath $env:RSB_PID_PATH
    Write-Output "Stopped Gray Remote support on $env:RSB_NAME."
  '
  exit $?
fi

if [[ ! -t 0 ]]; then
  echo "Run this script from an interactive Git Bash terminal so you can approve or cancel." >&2
  exit 1
fi

printf 'This will connect %s to Gray Remote at %s. The support operator can run commands on this PC.\n' "$computer_name" "$SERVER"
read -r -p "Continue? [y/N] " answer
if [[ ! "$answer" =~ ^[Yy]([Ee][Ss])?$ ]]; then
  echo "Cancelled. Nothing was downloaded or started."
  exit 0
fi

if [[ -f "$pid_path" ]]; then
  existing_pid="$(tr -d '\r\n' < "$pid_path")"
  export RSB_EXISTING_PID="$existing_pid"
  if [[ "$existing_pid" =~ ^[0-9]+$ ]] && powershell.exe -NoProfile -Command '
    $process = Get-Process -Id ([int]$env:RSB_EXISTING_PID) -ErrorAction SilentlyContinue
    if ($process -and $process.Path -and [IO.Path]::GetFullPath($process.Path) -ieq [IO.Path]::GetFullPath($env:RSB_AGENT_PATH)) { exit 0 }
    exit 1
  ' ; then
    echo "Gray Remote is already running on $computer_name (PID $existing_pid)."
    exit 0
  fi
fi

session_path="$state_dir/session.id"
if [[ -f "$session_path" ]]; then
  session_id="$(tr -d '\r\n' < "$session_path")"
else
  session_uuid="$(powershell.exe -NoProfile -Command '[guid]::NewGuid().ToString("N")' | tr -d '\r\n')"
  if [[ ! "$session_uuid" =~ ^[[:xdigit:]]{32}$ ]]; then
    echo "Could not create a stable session ID." >&2
    exit 1
  fi
  session_id="$computer_name-$session_uuid"
  printf '%s\n' "$session_id" > "$session_path"
fi
export RSB_SESSION="$session_id"

timestamp="$(date '+%Y%m%d-%H%M%S')"
export RSB_STDOUT_PATH="$(cygpath -aw "$state_dir/agent-$timestamp.out.log")"
export RSB_STDERR_PATH="$(cygpath -aw "$state_dir/agent-$timestamp.err.log")"

temporary_agent="$agent_path.download"
checksum_path="$state_dir/rsb-agent.exe.sha256"
curl.exe --fail --location --silent --show-error --connect-timeout 15 --max-time 300 "$RELEASE_BASE/rsb-agent.exe" --output "$temporary_agent"
curl.exe --fail --location --silent --show-error --connect-timeout 15 --max-time 60 "$RELEASE_BASE/rsb-agent.exe.sha256" --output "$checksum_path"

expected_hash="$(tr -d ' \r\n' < "$checksum_path")"
actual_hash="$(sha256sum "$temporary_agent" | awk '{print $1}')"
if [[ ! "$expected_hash" =~ ^[[:xdigit:]]{64}$ || "${actual_hash,,}" != "${expected_hash,,}" ]]; then
  rm -f "$temporary_agent" "$checksum_path"
  echo "Agent checksum verification failed. Nothing was started." >&2
  exit 1
fi
mv -f "$temporary_agent" "$agent_path"

export RSB_MODE="start"
powershell.exe -NoProfile -Command '
  $ErrorActionPreference = "Stop"
  if (Test-Path -LiteralPath $env:RSB_PID_PATH -PathType Leaf) {
    $existingPid = [int](Get-Content -LiteralPath $env:RSB_PID_PATH -Raw).Trim()
    $existingProcess = Get-Process -Id $existingPid -ErrorAction SilentlyContinue
    if ($existingProcess) {
      if ($existingProcess.Path -and [IO.Path]::GetFullPath($existingProcess.Path) -ieq [IO.Path]::GetFullPath($env:RSB_AGENT_PATH)) {
        Write-Output "Gray Remote is already running on $env:RSB_NAME (PID $existingPid)."
        exit 0
      }
      throw "PID $existingPid is in use by another process. Refusing to replace its tracking file."
    }
    Remove-Item -LiteralPath $env:RSB_PID_PATH
  }
  $arguments = @("--server", $env:RSB_SERVER, "--session", $env:RSB_SESSION, "--name", $env:RSB_NAME)
  $process = Start-Process -FilePath $env:RSB_AGENT_PATH -ArgumentList $arguments -WorkingDirectory $env:RSB_STATE_DIR -WindowStyle Minimized -RedirectStandardOutput $env:RSB_STDOUT_PATH -RedirectStandardError $env:RSB_STDERR_PATH -PassThru
  Set-Content -LiteralPath $env:RSB_PID_PATH -Value $process.Id -Encoding ASCII
  Write-Output "Started Gray Remote on $env:RSB_NAME (PID $($process.Id))."
'
