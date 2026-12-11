#!/usr/bin/env node
import WebSocket from "ws";
import readline from "node:readline";

const DEFAULT_SERVER = process.env.RSB_SERVER || "wss://rsb-relay.onrender.com/ws";
const DEFAULT_TOKEN = process.env.RSB_TOKEN || "";
const DEFAULT_SESSION = process.env.RSB_SESSION || "";
const REQ_TIMEOUT_MS = Number(process.env.RSB_TIMEOUT_MS || 120000);

// sessionId -> { ws, ready:Promise, queue:[], pending:Map }
const sessions = new Map();

function log(...a) { console.error("[rsb-mcp]", ...a); }

function wsUrl(session) {
  const sep = DEFAULT_SERVER.includes("?") ? "&" : "?";
  return DEFAULT_SERVER + sep + "role=controller&session=" + encodeURIComponent(session) + (DEFAULT_TOKEN ? "&token=" + encodeURIComponent(DEFAULT_TOKEN) : "");
}

function ensureSession(sessionId) {
  if (!sessionId) throw new Error("session is required (pass session argument or set RSB_SESSION)");
  if (sessions.has(sessionId)) {
    const s = sessions.get(sessionId);
    if (s.ws && (s.ws.readyState === WebSocket.OPEN || s.ws.readyState === WebSocket.CONNECTING)) return s;
    sessions.delete(sessionId);
  }
  const s = { sessionId, ws: null, pending: new Map(), buf: [], open: false };
  s.ws = new WebSocket(wsUrl(sessionId));
  s.ws.on("open", () => { s.open = true; log("connected", sessionId); });
  s.ws.on("message", (buf) => {
    let msg; try { msg = JSON.parse(buf.toString()); } catch { return; }
    if ((msg.type === "command_result" || msg.type === "error") && msg.id && s.pending.has(msg.id)) {
      const p = s.pending.get(msg.id); s.pending.delete(msg.id); p.resolve(msg);
    } else {
      s.buf.push(msg); if (s.buf.length > 200) s.buf.shift();
    }
  });
  s.ws.on("close", () => { s.open = false; for (const [id, p] of s.pending) p.reject(new Error("relay disconnected")); s.pending.clear(); sessions.delete(sessionId); log("disconnected", sessionId); });
  s.ws.on("error", (e) => { log("ws error", sessionId, e.message); });
  sessions.set(sessionId, s);
  return s;
}

function waitOpen(s) {
  return new Promise((resolve, reject) => {
    if (s.ws.readyState === WebSocket.OPEN) return resolve();
    const t = setTimeout(() => reject(new Error("timeout connecting to relay")), 15000);
    s.ws.once("open", () => { clearTimeout(t); resolve(); });
    s.ws.once("error", (e) => { clearTimeout(t); reject(e); });
    s.ws.once("close", () => { clearTimeout(t); reject(new Error("relay closed during connect")); });
  });
}

async function callRemote(args) {
  const session = String(args.session || DEFAULT_SESSION || "").trim();
  if (!session) throw new Error("session is required");
  const s = ensureSession(session);
  await waitOpen(s);
  const id = "m-" + Math.random().toString(16).slice(2, 10);
  const action = String(args.action || "");
  const msg = { type: "command_request", id, action, confirmed: !!args.confirmed, destructive: !!args.destructive };
  if (args.command != null) msg.command = String(args.command);
  if (args.shell != null) msg.shell = String(args.shell);
  if (args.path != null) msg.path = String(args.path);
  if (args.content != null) msg.content = String(args.content);
  if (args.query != null) msg.query = String(args.query);
  // client-side guard mirror
  if (action === "write_file") msg.destructive = true;
  const out = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { s.pending.delete(id); reject(new Error("timeout waiting for agent response")); }, REQ_TIMEOUT_MS);
    s.pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    s.ws.send(JSON.stringify(msg), (err) => { if (err) { clearTimeout(timer); s.pending.delete(id); reject(err); } });
  });
  return out;
}

const TOOLS = [
  {
    name: "remote_system_info",
    description: "Get system info from a connected remote Windows target via the relay. Read-only.",
    inputSchema: { type: "object", properties: { session: { type: "string", description: "Target session code printed by rsb-agent.exe" } }, required: [] }
  },
  {
    name: "remote_list_files",
    description: "List files/directories on the remote target. Read-only.",
    inputSchema: { type: "object", properties: { session: { type: "string" }, path: { type: "string", description: "Directory path, e.g. C:\\rman" } }, required: ["path"] }
  },
  {
    name: "remote_read_file",
    description: "Read a UTF-8 text file from the remote target (max 1MB). Read-only.",
    inputSchema: { type: "object", properties: { session: { type: "string" }, path: { type: "string" } }, required: ["path"] }
  },
  {
    name: "remote_write_file",
    description: "Write/overwrite a file on the remote target. DESTRUCTIVE: requires confirmed=true. Agent auto-creates a timestamped backup before overwrite.",
    inputSchema: { type: "object", properties: { session: { type: "string" }, path: { type: "string" }, content: { type: "string" }, confirmed: { type: "boolean", description: "Must be true to proceed. Human confirmation required." } }, required: ["path", "content", "confirmed"] }
  },
  {
    name: "remote_check_processes",
    description: "List/check running processes on the remote target, optionally filtered by name/path. Read-only.",
    inputSchema: { type: "object", properties: { session: { type: "string" }, query: { type: "string", description: "Optional process name filter" } }, required: [] }
  },
  {
    name: "remote_run_command",
    description: "Run a shell command on the remote target (powershell default, or cmd). Destructive/state-changing commands require confirmed=true and are blocked otherwise. Prefer read-only/diagnostic commands first.",
    inputSchema: { type: "object", properties: {
      session: { type: "string" },
      command: { type: "string", description: "Command to execute" },
      shell: { type: "string", enum: ["powershell", "cmd"], description: "Shell to use (default powershell)" },
      confirmed: { type: "boolean", description: "Required true for destructive/state-changing commands" },
      destructive: { type: "boolean", description: "Set true if command is destructive/state-changing" }
    }, required: ["command"] }
  }
];

function textResult(obj, isError=false) {
  return { content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) }], isError };
}

async function handleTool(name, args) {
  try {
    switch (name) {
      case "remote_system_info": return textResult(await callRemote({ ...args, action: "system_info" }));
      case "remote_list_files": return textResult(await callRemote({ ...args, action: "list_files" }));
      case "remote_read_file": return textResult(await callRemote({ ...args, action: "read_file" }));
      case "remote_write_file": return textResult(await callRemote({ ...args, action: "write_file", destructive: true }));
      case "remote_check_processes": return textResult(await callRemote({ ...args, action: "check_processes" }));
      case "remote_run_command": return textResult(await callRemote({ ...args, action: "run_command" }));
      default: return textResult({ error: "unknown tool: " + name }, true);
    }
  } catch (e) {
    return textResult({ error: String(e.message || e) }, true);
  }
}

function send(msg) { process.stdout.write(JSON.stringify(msg) + "\n"); }

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    return send({ jsonrpc: "2.0", id, result: {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "remote-support-bridge", version: "0.1.0" }
    }});
  }
  if (method === "notifications/initialized" || method === "initialized") return;
  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    const result = await handleTool(name, args);
    return send({ jsonrpc: "2.0", id, result });
  }
  if (id != null) {
    return send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found: " + method } });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  const s = line.trim(); if (!s) return;
  let msg; try { msg = JSON.parse(s); } catch { return; }
  try { await handle(msg); } catch (e) {
    if (msg.id != null) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(e.message || e) } });
  }
});
rl.on("close", () => process.exit(0));
log("started; server=", DEFAULT_SERVER, "defaultSession=", DEFAULT_SESSION || "(none)", "token=", DEFAULT_TOKEN ? "(set)" : "(none)");
