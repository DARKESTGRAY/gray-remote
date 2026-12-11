# Remote Support Bridge (MVP)

Lightweight system to troubleshoot/fix remote Windows PCs from home via an outbound-only agent + relay + control UI. No VS Code/Node/Go/Rust required on the target (just the agent `.exe`).

## Repo layout
- `relay/` — Node.js WebSocket relay (pairs agent <-> controller). Also serves `web/`.
- `web/` — minimal control dashboard (static, no build).
- `agent/` — Rust portable Windows agent (single exe). Outbound WSS/WS, runs commands/tools.
- `bridge/` — tiny Node CLI bridge (stdin JSON -> relay -> stdout JSON) for OpenCode/agent wiring.
- `docs/` — architecture, protocol, safety model, worklog.

## Quick start (local test)
1. Relay:
   ```powershell
   cd relay; npm install; npm start
   ```
   Opens http://localhost:8787 (UI) and ws://localhost:8787/ws

2. Agent (on target/test Windows PC):
   ```powershell
   cd agent; cargo build --release
   .\target\release\rsb-agent.exe --server ws://YOUR_RELAY:8787/ws
   ```
   It prints `SESSION_CODE=xxxxxxxx` (ephemeral pairing code).

3. Control: open the web UI, enter the session code, connect, run `system_info` / `run_command`.

4. CLI/OpenCode bridge:
   ```powershell
   cd bridge; npm install
   echo {"action":"system_info"} | node bridge.js --server ws://YOUR_RELAY:8787/ws --session CODE
   ```

## Safety (enforced at agent + relay + UI/bridge)
- Outbound-only agent connection (no port forwarding on target).
- Ephemeral session code per agent run (no persistence by default).
- Destructive commands / `write_file` require `confirmed:true` (human-in-the-loop).
- `write_file` auto-creates a timestamped backup in `.rsb-backups/` next to the file before overwrite.
- Output is truncated (200KB cap) to avoid flooding.

## Env/config
- Relay: `PORT` (default 8787), `RELAY_TOKEN` (optional shared secret; required on controller connects when set).
- Agent: `RSB_SERVER`, `RSB_SESSION`, `RSB_NAME` or `--server/--session/--name`.

## Status
Phase 1 MVP scaffolding: remote command exec + file list/read/write + process/system info + web test harness + CLI bridge. See `docs/ARCHITECTURE.md` and `docs/PROTOCOL.md`.
