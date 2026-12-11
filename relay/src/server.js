import { WebSocketServer, WebSocket } from "ws";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const TOKEN = process.env.RELAY_TOKEN || ""; // optional shared secret for control side

// sessionId -> { agent: ws|null, controllers: Set<ws>, meta: {}, createdAt }
const sessions = new Map();
const lobbies = new Set(); // controllers connected without a session (dashboard lobby)

function broadcastLobbies(obj) {
  for (const c of lobbies) send(c, obj);
}

function sid() { return crypto.randomBytes(4).toString("hex"); } // ephemeral pairing code
function now() { return new Date().toISOString(); }
function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }

function send(ws, obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}
function broadcastControllers(session, obj) {
  for (const c of session.controllers) send(c, obj);
}
function sessionSummary(id, s) {
  return { sessionId: id, agentConnected: !!(s.agent && s.agent.readyState === WebSocket.OPEN), meta: s.meta || {}, controllers: s.controllers.size, createdAt: s.createdAt };
}

function ensureSession(id) {
  if (!sessions.has(id)) sessions.set(id, { agent: null, controllers: new Set(), meta: {}, createdAt: now() });
  return sessions.get(id);
}

const server = http.createServer((req, res) => {
  // minimal static UI
  if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
    const p = path.join(__dirname, "..", "..", "web", "index.html");
    fs.readFile(p, (err, buf) => {
      if (err) { res.writeHead(404); return res.end("not found"); }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(buf);
    });
    return;
  }
  if (req.method === "GET" && req.url === "/api/sessions") {
    if (TOKEN && req.headers["x-relay-token"] !== TOKEN) { res.writeHead(401); return res.end("unauthorized"); }
    const list = [...sessions.entries()].map(([id, s]) => sessionSummary(id, s));
    res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(list));
  }
  res.writeHead(404); res.end("not found");
});

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const role = url.searchParams.get("role"); // agent | controller
  if (!["agent", "controller"].includes(role)) { socket.destroy(); return; }
  if (role === "controller" && TOKEN && url.searchParams.get("token") !== TOKEN) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => { ws._role = role; ws._url = url; wss.emit("connection", ws, req); });
});

wss.on("connection", (ws) => {
  const role = ws._role;
  const url = ws._url;
  let sessionId = (url.searchParams.get("session") || "").trim();
  let session = null;

  if (role === "agent") {
    if (!sessionId) sessionId = sid();
    session = ensureSession(sessionId);
    // replace existing agent (single agent per session)
    if (session.agent && session.agent.readyState === WebSocket.OPEN) {
      try { session.agent.close(4001, "replaced"); } catch {}
    }
    session.agent = ws;
    ws._sessionId = sessionId;
    send(ws, { type: "registered", sessionId, ts: now() });
    const onlineMsg = { type: "agent_status", sessionId, status: "online", meta: session.meta, ts: now() };
    broadcastControllers(session, onlineMsg);
    broadcastLobbies(onlineMsg);
    console.log(`[agent] online session=${sessionId}`);
  } else {
    // controller can attach without a session: lobby sees all agents + status updates
    if (!sessionId) {
      ws._sessionId = null;
      ws._lobby = true;
      lobbies.add(ws);
      send(ws, { type: "lobby_joined", sessions: [...sessions.entries()].map(([id, ss]) => sessionSummary(id, ss)), ts: now() });
      console.log(`[ctrl] joined lobby`);
      ws.on('message', (buf) => {
        const msg = safeJson(buf.toString());
        if (!msg) return;
        if (msg.type === 'list_sessions') {
          send(ws, { type: 'sessions', sessions: [...sessions.entries()].map(([id, ss]) => sessionSummary(id, ss)), ts: now() });
        }
      });
      ws.on('close', () => { lobbies.delete(ws); console.log(`[ctrl] left lobby`); });
      return;
    }
    session = ensureSession(sessionId);
    session.controllers.add(ws);
    ws._sessionId = sessionId;
    send(ws, { type: "controller_joined", sessionId, agentOnline: !!(session.agent && session.agent.readyState === WebSocket.OPEN), meta: session.meta, ts: now() });
    console.log(`[ctrl] joined session=${sessionId}`);
  }

  ws.on("message", (buf) => {
    const msg = safeJson(buf.toString());
    if (!msg || typeof msg !== "object") return;
    const s = sessions.get(ws._sessionId);
    if (!s) return;

    if (role === "agent") {
      // agent -> controllers
      if (msg.type === "hello") { s.meta = { ...s.meta, ...(msg.meta || {}) }; }
      // normalize: always include sessionId
      const out = { ...msg, sessionId: ws._sessionId, ts: msg.ts || now() };
      // handle command results / events / pong
      broadcastControllers(s, out);
      if (msg.type === "command_result" || msg.type === "error") {
        console.log(`[agent->ctrl] session=${ws._sessionId} type=${msg.type} id=${msg.id || ""}`);
      }
    } else {
      // controller -> agent
      if (!s.agent || s.agent.readyState !== WebSocket.OPEN) {
        return send(ws, { type: "error", error: "agent_offline", sessionId: ws._sessionId, id: msg.id });
      }
      // enforce confirmation for destructive actions at relay layer too (defense in depth)
      if (msg.type === "command_request") {
        const action = String(msg.action || "");
        const cmd = String(msg.command || "").toLowerCase();
        const destructivePatterns = [
          /\bdel\b/,/\berase\b/,/\bremove-item\b/,/\brm\b/,/\brmdir\b/,/\brd\b/,
          /\bformat-volume\b/,/\bclear-disk\b/,/\binitialize-disk\b/,/\bformat\s+[a-z]:/i,
          /\breg\s+(add|delete|import)\b/,/\bregedit\b/,
          /\bstop-service\b/,/\brestart-service\b/,/\bset-service\b/,/\bsc\s+(stop|delete|config)\b/,
          /\btaskkill\b/,/\bstop-process\b/,/\bshutdown\b/,/\brestart-computer\b/,/\bstop-computer\b/,
          /\bdiskpart\b/,/\bbcdedit\b/,
          /\bdisable-\w+/,/\benable-\w+/,/\bnew-localuser\b/,/\bremove-localuser\b/,/\bset-localuser\b/,
          /\bnet\s+(user|localgroup|share)\b/,/\bicacls\b/,/\btakeown\b/,/\battrib\b/,
          /\bset-content\b/,/\bout-file\b/,/\badd-content\b/,/\bclear-content\b/,/\bset-itemproperty\b/,/\bnew-itemproperty\b/,
          /\bmove-item\b/,/\bcopy-item\b/,/\brename-item\b/,/\bren\s+\S/,/\bnew-item\b/,/\bmkdir\b/,/\bmd\s+\S/,
          /\bremove-partition\b/,/\bremove-physicaldisk\b/
        ];
        const heuristic = destructivePatterns.some(r => r.test(cmd));
        const destructive = !!msg.destructive || action === "write_file" || (action === "run_command" && heuristic);
        const confirmed = !!msg.confirmed;
        if (destructive && !confirmed) {
          return send(ws, { type: "error", error: "confirmation_required", id: msg.id, sessionId: ws._sessionId, reason: "destructive_requires_confirmation" });
        }
        msg.destructive = destructive;
        msg.relay = { receivedAt: now() };
      }
      send(s.agent, { ...msg, sessionId: ws._sessionId });
      console.log(`[ctrl->agent] session=${ws._sessionId} type=${msg.type} id=${msg.id || ""}`);
    }
  });

  ws.on("close", () => {
    const s = sessions.get(ws._sessionId);
    if (!s) return;
    if (role === "agent" && s.agent === ws) {
      s.agent = null;
      const offMsg = { type: "agent_status", sessionId: ws._sessionId, status: "offline", ts: now() };
      broadcastControllers(s, offMsg);
      broadcastLobbies(offMsg);
      console.log(`[agent] offline session=${ws._sessionId}`);
    } else if (role === "controller") {
      s.controllers.delete(ws);
      console.log(`[ctrl] left session=${ws._sessionId}`);
    }
    // GC empty sessions (no agent, no controllers)
    if (!s.agent && s.controllers.size === 0) sessions.delete(ws._sessionId);
  });
});

server.listen(PORT, () => {
  console.log(`relay listening on http://localhost:${PORT}`);
  console.log(`ws agent:      ws://localhost:${PORT}/ws?role=agent&session=<optional>`);
  console.log(`ws controller: ws://localhost:${PORT}/ws?role=controller&session=<id>${TOKEN?"&token=***":""}`);
});





