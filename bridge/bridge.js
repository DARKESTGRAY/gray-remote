import WebSocket from "ws";
import readline from "node:readline";

// Minimal control-side bridge for Phase 1 testing / OpenCode wiring.
// Usage:
//   node bridge.js --server ws://host:8787/ws --session CODE [--token TOKEN]
// Commands (stdin JSON lines):
//   {"action":"run_command","command":"whoami","shell":"powershell"}
//   {"action":"list_files","path":"C:\\"}
//   {"action":"read_file","path":"C:\\rman\\pos.dbf"}
//   {"action":"write_file","path":"C:\\temp\\t.txt","content":"hi","confirmed":true}
//   {"action":"check_processes","query":"rman"}
//   {"action":"system_info"}

const args = process.argv.slice(2);
function arg(name, def="") { const i = args.indexOf(name); return i >= 0 ? (args[i+1] ?? def) : def; }
const server = arg("--server", process.env.RSB_SERVER || "ws://127.0.0.1:8787/ws");
const session = arg("--session", process.env.RSB_SESSION || "");
const token = arg("--token", process.env.RSB_TOKEN || "");
if (!session) { console.error("missing --session CODE"); process.exit(2); }

const sep = server.includes("?") ? "&" : "?";
const url = server + sep + "role=controller&session=" + encodeURIComponent(session) + (token ? "&token=" + encodeURIComponent(token) : "");
const ws = new WebSocket(url);

ws.on("open", () => {
  console.error(`[bridge] connected session=${session}`);
  console.error('[bridge] send JSON lines, e.g. {"action":"system_info"}');
});
ws.on("message", (buf) => {
  try { console.log(buf.toString()); } catch { console.log(String(buf)); }
});
ws.on("close", () => { console.error("[bridge] disconnected"); process.exit(0); });
ws.on("error", (e) => { console.error("[bridge] error", e.message); });

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const s = line.trim(); if (!s) return;
  let msg;
  try { msg = JSON.parse(s); } catch { console.error("[bridge] invalid json"); return; }
  const id = msg.id || ("b-" + Math.random().toString(16).slice(2, 10));
  const req = { type: "command_request", id, ...msg };
  // bridge-side safety echo
  const destructive = !!req.destructive || (req.action === "write_file") || isDestructive(req.command);
  if (destructive && !req.confirmed) {
    console.error(`[bridge] BLOCKED destructive action id=${id} action=${req.action}. Re-send with \"confirmed\":true`);
    return;
  }
  req.destructive = destructive;
  ws.send(JSON.stringify(req));
  console.error(`[bridge] sent id=${id} action=${req.action}`);
});

function isDestructive(cmd="") {
  const s = cmd.toLowerCase();
  return ["del ","remove-item","rm ","rmdir"," reg ","stop-service","restart-service","sc stop","taskkill","shutdown","format","set-content","out-file","move-item","copy-item",">"].some(p=>s.includes(p));
}
