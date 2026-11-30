// Builder quality against a real model (10-builder.md §6): runs the golden prompts on a running Pi
// Web, waits for each proposal and compares its node types with the ones the golden expects. Meant
// to run monthly (cron, or a Pi Web workflow: Schedule Trigger → Execute Command running this).
//
//   node e2e/workflows/builder-golden-live.mjs --model provider/modelId [--base http://127.0.0.1:30141]
//        [--project /path/allowed/project] [--report builder-golden.json] [--timeout 300]
//
// It creates one workflow per prompt and deletes it again. Each run costs model tokens.
// Exit code 1 when a prompt produced no proposal or misses an expected node type.

import { readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index].replace(/^--/, ""), process.argv[index + 1]);
const base = args.get("base") ?? process.env.E2E_BASE_URL ?? "http://127.0.0.1:30141";
const model = args.get("model");
if (!model || !model.includes("/")) {
  console.error("usage: node e2e/workflows/builder-golden-live.mjs --model provider/modelId [--base URL] [--project DIR] [--report FILE]");
  process.exit(2);
}
const [provider, ...rest] = model.split("/");
const modelId = rest.join("/");
const project = args.get("project") ?? join(homedir(), "pi-cwd");
const timeoutMs = Number(args.get("timeout") ?? 300) * 1000;
const GOLDEN = fileURLToPath(new URL("../../lib/workflows/builder/__fixtures__/golden/", import.meta.url));

async function api(path, init = {}) {
  const response = await fetch(`${base}${path}`, { ...init, headers: { "content-type": "application/json", ...(process.env.PI_WEB_PASSWORD ? { authorization: `Basic ${Buffer.from(`pi:${process.env.PI_WEB_PASSWORD}`).toString("base64")}` } : {}), ...(init.headers ?? {}) } });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${response.status} ${typeof body === "string" ? body : body.error ?? JSON.stringify(body)}`);
  return body;
}

/** Node types the recorded answer proposed (full workflow or the values of a JSON patch). */
function expectedTypes(golden) {
  const types = new Set();
  const visit = (value) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach(visit);
    if (typeof value.type === "string" && /^[a-z][a-z0-9-]*\.[A-Za-z]/.test(value.type) && ("parameters" in value || "name" in value)) types.add(value.type);
    Object.values(value).forEach(visit);
  };
  for (const step of golden.steps ?? []) if (step.tool === "workflow_propose") visit(step.args);
  return types;
}

function fill(value) {
  return JSON.parse(JSON.stringify(value).replaceAll("{{PROJECT}}", project.replaceAll("\\", "\\\\")));
}

const files = (await readdir(GOLDEN)).filter((name) => name.endsWith(".json")).sort();
const results = [];
for (const file of files) {
  const golden = JSON.parse(await readFile(join(GOLDEN, file), "utf8"));
  const expected = expectedTypes(golden);
  const started = Date.now();
  let workflowId;
  const result = { prompt: file, expected: [...expected], proposed: [], missing: [], issues: [], seconds: 0, ok: false };
  try {
    const created = await api("/api/workflows", { method: "POST", body: JSON.stringify(golden.base ? { workflow: fill(golden.base) } : { name: `Golden ${file}` }) });
    workflowId = created.workflow.id;
    await api(`/api/workflows/${workflowId}/builder`, { method: "POST", body: JSON.stringify({ message: golden.prompt.replaceAll("{{PROJECT}}", project), provider, modelId }) });
    let proposal;
    while (!proposal && Date.now() - started < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      proposal = (await api(`/api/workflows/${workflowId}/builder/proposal`)).proposal;
    }
    if (!proposal) throw new Error(`no proposal within ${timeoutMs / 1000} s`);
    result.proposed = [...new Set(proposal.workflow.nodes.map((node) => node.type))];
    result.missing = [...expected].filter((type) => !result.proposed.includes(type));
    result.issues = (proposal.issues ?? []).filter((issue) => issue.severity === "error").map((issue) => issue.message);
    result.ok = result.missing.length === 0 && result.issues.length === 0;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  } finally {
    result.seconds = Math.round((Date.now() - started) / 1000);
    if (workflowId) await api(`/api/workflows/${workflowId}`, { method: "DELETE" }).catch(() => undefined);
  }
  results.push(result);
  console.log(`${result.ok ? "ok  " : "FAIL"} ${file} (${result.seconds} s)${result.missing.length ? ` missing ${result.missing.join(", ")}` : ""}${result.error ? ` ${result.error}` : ""}`);
}
const report = { model, base, at: new Date().toISOString(), passed: results.filter((entry) => entry.ok).length, total: results.length, results };
if (args.get("report")) await writeFile(args.get("report"), `${JSON.stringify(report, null, 2)}\n`);
console.log(`${report.passed}/${report.total} golden prompts passed with ${model}`);
process.exit(report.passed === report.total ? 0 : 1);
