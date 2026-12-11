# OpenCode / AI agent wiring

This bridge lets the **control-side** OpenCode/LLM do the thinking, and the remote `rsb-agent.exe` do the execution.

## 1) MCP server (recommended) — gives OpenCode remote tools

`bridge/mcp-server.js` is a local MCP (stdio) server exposing:
- `remote_system_info({session})`
- `remote_list_files({session,path})`
- `remote_read_file({session,path})`
- `remote_write_file({session,path,content,confirmed})` *(destructive, auto-backup)*
- `remote_check_processes({session,query})`
- `remote_run_command({session,command,shell,confirmed,destructive})`

### Add to OpenCode config (`~/.config/opencode/opencode.jsonc` or project `opencode.jsonc`)
```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "remote-bridge": {
        "type": "local",
        "command": ["node", "C:/Users/PC/Desktop/gray/gray remote/bridge/mcp-server.js"],
        "environment": {
          "RSB_SERVER": "wss://rsb-relay.onrender.com/ws",
          "RSB_TOKEN": "{env:RSB_TOKEN}",
          "RSB_SESSION": "{env:RSB_SESSION}"
        },
        "timeout": { "startup": 15000, "execution": 120000 }
      }
    }
  }
}
```

Set env vars before launching OpenCode (do NOT hardcode the token in config):
```powershell
$env:RSB_TOKEN = "<relay token from Render>"
$env:RSB_SESSION = "<session code printed by rsb-agent.exe>"
opencode
```

Then in OpenCode, the agent can call `remote_*` tools to inspect/fix the target machine. Confirm destructive actions by passing `confirmed:true` only after human approval.

## 2) CLI bridge (manual / script)
```powershell
cd bridge
npm install
$env:RSB_TOKEN="<token>"
echo '{"action":"system_info"}' | node bridge.js --server wss://rsb-relay.onrender.com/ws --session <CODE> --token $env:RSB_TOKEN
```

## Safety
- Read-only tools: system_info, list_files, read_file, check_processes.
- `remote_run_command` / `remote_write_file`: require `confirmed:true` for destructive/state-changing actions (enforced by bridge + relay + agent). Agent creates `.rsb-backups/` before overwrite.
- Keep `RSB_TOKEN` secret; rotate if exposed.
