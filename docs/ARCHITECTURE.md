# Architecture (Phase 1 MVP)

## Components
1. **Target Agent (Rust, Windows, single .exe)**
   - Connects OUTBOUND to relay over `ws://`/`wss://` (works behind NAT/firewalls; no listening port).
   - On connect: sends `hello` (hostname/user/os/version). Receives `registered` with ephemeral `sessionId` (pairing code) unless a session was pre-set.
   - Executes tool requests and returns JSON results: `run_command` (PowerShell/cmd), `list_files`, `read_file`, `write_file`, `check_processes`, `system_info`.
   - Safety: blocks destructive commands / writes unless `confirmed:true`; auto-backups before overwrite; truncates large output.
   - Reconnects with backoff. No persistence by default (ephemeral code each run).

2. **Relay Server (Node.js, `ws`)**
   - Single process, no DB. Holds in-memory session map: `sessionId -> {agent ws, controller ws set, meta}`.
   - WebSocket endpoint `/ws?role=agent|controller&session=...&token=...`.
   - Routes `command_request` controller->agent and `command_result` agent->controllers.
   - Defense-in-depth: rejects destructive requests without `confirmed:true`; optional `RELAY_TOKEN` gates controllers.
   - Serves static web UI and `/api/sessions` (token-gated when configured).

3. **Web Control UI (static HTML/JS)**
   - Connects to relay as controller with session code (+token). Shows agent status and a real command/output log.
   - Action form for the 6 tools; explicit "confirm destructive action" checkbox.
   - Minimal/utilitarian, no fake metrics.

4. **CLI Bridge (Node.js)**
   - Connects as controller; reads stdin JSON lines, emits stdout JSON results. Enables OpenCode/LLM tool-calling to drive the same protocol.

## Data flow
Controller/UI/Bridge --(wss outbound)--> Relay <--(wss outbound)-- Agent
- Agent never listens; both sides dial out.
- Relay authenticates by session pairing + optional token; can be placed behind TLS terminator (Caddy/nginx) for WSS.

## Security model (MVP)
- Ephemeral random session code (64-bit hex) printed by agent at startup.
- Optional `RELAY_TOKEN` for control-plane auth.
- Human-in-the-loop confirmation for destructive/state-changing actions (UI + bridge + relay + agent).
- Automatic timestamped backup before any file overwrite (`.rsb-backups/` beside file).
- Read truncation / size caps.
- No shell-escape interpolation; commands passed as args to `cmd.exe /C` or `powershell -Command`.
- Recommended deployment: run relay behind HTTPS/WSS; keep token secret; single-user.

## Known MVP limits / next phases
- No end-to-end payload encryption beyond TLS (relay can see traffic) -> Phase 2: per-session E2E key (agent prints pubkey fingerprint).
- No auth accounts/multi-tenant RBAC -> Phase 2.
- No PTY streaming (command is request/response) -> Phase 2: interactive PTY via ConPTY.
- No persistent agent install/service -> Phase 2: opt-in service with pinned cert/token.
- Destructive-command heuristic is best-effort; confirmation gate is the real control.
- No file upload chunking/checksums -> Phase 2.
