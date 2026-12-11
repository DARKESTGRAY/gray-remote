# OpenCode / LLM tool wiring (Phase 1)

The `bridge/bridge.js` process is the simplest integration point: it speaks the relay protocol and exposes a stdin/stdout JSON-line interface.

## Run
```powershell
cd bridge
npm install
node bridge.js --server ws://RELAY:8787/ws --session CODE [--token TOKEN]
```

## Send a tool call (one JSON object per line on stdin)
```json
{"action":"system_info"}
{"action":"run_command","command":"Get-Process | Select-Object -First 5","shell":"powershell"}
{"action":"list_files","path":"C:\\rman"}
{"action":"read_file","path":"C:\\rman\\pos.dbf"}
{"action":"check_processes","query":"rman"}
{"action":"write_file","path":"C:\\rman\\test.txt","content":"hello","confirmed":true}
```

## Receive
Each agent response is printed as one JSON line on stdout (`command_result` / `error` / `agent_status`).

## How OpenCode would use it (Phase 2)
Expose these as MCP/tools backed by the bridge:
- `remote_run_command({session, command, shell, confirmed})`
- `remote_read_file({session, path})`
- `remote_write_file({session, path, content, confirmed})`
- `remote_list_files({session, path})`
- `remote_check_processes({session, query})`
- `remote_system_info({session})`

The MCP server would hold the WS connection per session and return the matching `command_result` for the request `id`. For now, the CLI bridge is enough to test end-to-end and to script.
