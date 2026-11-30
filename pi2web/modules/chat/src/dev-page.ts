// A bare chat page for trying the server without the real UI (P2W_DEV=1).
// Throwaway: the copied UI replaces it in Phase 2.
import type { App } from "@pi2web/server";

const HTML = `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Pi2Web dev chat</title>
<style>body{font:14px system-ui;margin:16px;max-width:900px}textarea,input{width:100%;box-sizing:border-box}
#out{white-space:pre-wrap;border:1px solid #ccc;padding:8px;min-height:120px}#log{color:#666;font:12px monospace;white-space:pre-wrap}</style>
<label>Folder <input id="cwd"></label>
<p><button id="new">New session</button> <span id="session"></span></p>
<textarea id="msg" rows="3" placeholder="Message or /command"></textarea>
<p><button id="send">Send</button> <button id="compact">/compact</button> <button id="abort">Abort</button></p>
<div id="out"></div><div id="log"></div>
<script src="/dev/chat.js"></script></html>`;

const SCRIPT = String.raw`
const $ = (s) => document.querySelector(s);
const out = $("#out"), logEl = $("#log");
let sessionId, events, running = false;
$("#cwd").value = new URLSearchParams(location.search).get("cwd") || "";
const log = (t) => { logEl.textContent = t + "\n" + logEl.textContent; };
async function api(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) { log("error: " + j.error); throw new Error(j.error); }
  return j;
}
const send = (command) => api("/api/agent/" + sessionId, command);
$("#new").onclick = async () => {
  const r = await api("/api/agent/new", { cwd: $("#cwd").value, type: "ensure_session" });
  sessionId = r.sessionId;
  $("#session").textContent = sessionId + " · " + (r.model ? r.model.provider + "/" + r.model.modelId : "no model");
  events?.close();
  events = new EventSource("/api/agent/" + sessionId + "/events");
  events.onmessage = (m) => handle(JSON.parse(m.data));
};
function handle(e) {
  if (e.type === "agent_start") running = true;
  if (e.type === "agent_settled") running = false;
  if (e.type === "message_start" && e.message && e.message.role === "assistant") out.textContent += "\n> ";
  if (e.type === "message_update" && e.assistantMessageEvent.type === "text_delta") out.textContent += e.assistantMessageEvent.delta;
  if (e.type === "compaction_end") log("compacted");
  if (e.type === "extension_ui_request") return dialog(e);
  if (e.type !== "message_update") log(e.type);
}
function dialog(r) {
  if (r.method === "notify") return log("notify: " + r.message);
  if (r.method === "select") {
    const v = prompt(r.title + "\n" + r.options.join(" | "));
    return send(v == null ? { type: "extension_ui_response", id: r.id, cancelled: true } : { type: "extension_ui_response", id: r.id, value: v });
  }
  if (r.method === "confirm") return send({ type: "extension_ui_response", id: r.id, confirmed: confirm(r.title + "\n" + (r.message || "")) });
  if (r.method === "input" || r.method === "editor") {
    const v = prompt(r.title, r.prefill || "");
    return send(v == null ? { type: "extension_ui_response", id: r.id, cancelled: true } : { type: "extension_ui_response", id: r.id, value: v });
  }
  log(r.method + " " + JSON.stringify(r));
}
$("#send").onclick = async () => {
  const message = $("#msg").value;
  $("#msg").value = "";
  const r = await send(running ? { type: "prompt", message, streamingBehavior: "steer" } : { type: "prompt", message });
  log("prompt " + r.data.disposition);
};
$("#compact").onclick = async () => { const r = await send({ type: "compact" }); log("compact: " + r.data.summary.slice(0, 60)); };
$("#abort").onclick = () => send({ type: "abort" });
`;

export function devRoutes(app: App): void {
  app.get("/dev/chat", (c) => c.html(HTML));
  app.get("/dev/chat.js", (c) => c.body(SCRIPT, 200, { "Content-Type": "text/javascript; charset=utf-8" }));
}
