# Protocol (Phase 1, JSON over WebSocket)

All messages are JSON objects with a `type` field.

## Agent -> Relay
- `hello`: `{ "type":"hello", "ts":ISO, "meta":{ "name","hostname","user","version","os" } }`
- `command_result`: `{ "type":"command_result", "id":"...", "action":"...", "ok":true|false, "result":{...}, "ts":ISO }`
- `pong`: `{ "type":"pong", "id":"...", "ts":ISO }`

## Relay -> Agent
- `registered`: `{ "type":"registered", "sessionId":"abcd1234", "ts":ISO }`
- `command_request`: see below
- `ping`: `{ "type":"ping", "id":"...", "ts":ISO }`

## Controller -> Relay -> Agent
`command_request`:
```json
{
  "type": "command_request",
  "id": "c-123",
  "action": "run_command|list_files|read_file|write_file|check_processes|system_info",
  "command": "whoami",
  "shell": "powershell|cmd",
  "path": "C:\\path",
  "content": "file body (write_file)",
  "query": "rman",
  "destructive": false,
  "confirmed": false
}
```

## Agent -> Relay -> Controller
`command_result`:
```json
{
  "type": "command_result",
  "id": "c-123",
  "action": "run_command",
  "ok": true,
  "result": { "exitCode": 0, "stdout": "...", "stderr": "", "truncated": false },
  "ts": "..."
}
```

## Safety rules
- `write_file`: ALWAYS requires `confirmed:true`. Agent creates `.rsb-backups/<name>.<ts>.bak` before overwrite.
- `run_command`: if command matches destructive heuristics (del/remove/stop-service/reg/taskkill/shutdown/format/redirection/write/set-content/move/copy/...) OR `destructive:true`, requires `confirmed:true`.
- Read/list/process/system_info are read-only (no confirmation).
- Relay rejects requests explicitly marked destructive and all unconfirmed `write_file` requests. The agent independently applies its command heuristic before execution.

## Errors
`{ "type":"error", "error":"confirmation_required|agent_offline|...", "id":"..." }`
or a `command_result` with `ok:false` and `result.error`.
