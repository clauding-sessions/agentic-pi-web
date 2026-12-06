/* eslint-disable @typescript-eslint/no-explicit-any -- the test reads JSON answers by path */
// T12.8: the remote runner end to end, with the orchestrator and the remote PC
// in two containers (run by `npm run test:slow`; skipped without Docker or pi).
// Once in one LAN, once in two networks that reach each other only through
// WireGuard (the orchestrator's UDP port forwarded on the PC's side, like a
// router; its TCP ports are out of the PC's reach). Each time:
// - pairing: an older runner from install-runner.sh, under a service loop;
// - a session on the PC, led through the orchestrator's API, whose shell runs
//   in the PC's sandbox;
// - delegation with `remote_task`; the PC loses its network in the middle of
//   the run, the run ends there, the orchestrator marks the session and the
//   delegating session waits; after the reconnect it gets the whole answer;
// - the orchestrator's models over the link (the key stays there);
// - the update: refused while remote maintenance is off, then the runner
//   updates itself and reports the orchestrator's version.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";
import { buildRunnerArchive, runnerScript } from "@pi2web/runner/maintenance";
import { skipWithoutPi, systemPi } from "@pi2web/server/testing";
import { Machine, dockerMissing, hostTools, image, must, network } from "./remote/docker.ts";
import { PIECES } from "./remote/replies.ts";
import { events, json, until } from "../src/remote.test-support.ts";

const skip = skipWithoutPi || dockerMissing();
const WEB_PORT = 8080;
const REMOTE_PORT = 47100;
const PAIRING_PORT = 47101;
const PC_HOME = "/home/ubuntu";
const PROJECT = `${PC_HOME}/project`;
const RUNNER_DIR = `${PC_HOME}/.config/pi2web-runner`;
const LAUNCHER = `${PC_HOME}/.local/share/pi2web-runner/bin/pi2web-runner`;
const PC = { user: "ubuntu" };
const PC_ENV = { PI_OFFLINE: "1" };
/** wg-quick with the userspace WireGuard (the test's kernel need not have the module). */
const WG_ENV = { WG_QUICK_USERSPACE_IMPLEMENTATION: "wireguard-go", WG_I_PREFER_BUGGY_USERSPACE_TO_POLISHED_KMOD: "1" };

type Call = (path: string, body?: unknown, method?: string) => Promise<Response>;

interface Site {
  orch: Machine;
  pc: Machine;
  /** The orchestrator's address in its own network: the remote listener binds it. */
  orchAddress: string;
  /** The PC's network, which the test cuts and restores. */
  pcNetwork: string;
  pcAddress: string;
  call: Call;
  password: string;
  llmKey: string;
  logs(): Promise<string>;
}

/** Two machines and their networks; everything is removed when the test ends. */
async function site(t: TestContext, topology: "lan" | "wireguard"): Promise<Site> {
  const tag = await image();
  const tools = hostTools(systemPi as string);
  const prefix = `p2w-e2e-${topology}`;
  const nets = topology === "lan" ? [await network(`${prefix}-net`)] : [await network(`${prefix}-orch`), await network(`${prefix}-pc`)];
  const [orchNet, pcNet = orchNet] = nets as [Awaited<ReturnType<typeof network>>, Awaited<ReturnType<typeof network>>?];
  // On the WireGuard site only the orchestrator's UDP port is forwarded, at the gateway of the PC's network.
  const publish = topology === "wireguard" ? [`${pcNet!.gateway}::51820/udp`] : [];
  const orch = await Machine.start({ name: `${prefix}-orchestrator`, image: tag, network: orchNet.name, tools, publish });
  const pc = await Machine.start({ name: `${prefix}-pc`, image: tag, network: pcNet!.name, tools });
  const logs = async () => {
    const read = async (m: Machine, file: string) => `--- ${m.name}:${file}\n${(await m.exec(["sh", "-c", `tail -n 60 ${file} 2>&1`])).stdout}`;
    return [await read(orch, "/tmp/orchestrator.log"), await read(pc, "/tmp/runner.log"), await read(pc, "/tmp/pc-llm.log")].join("\n");
  };
  t.after(async () => {
    if (process.env.P2W_E2E_KEEP) return;
    await orch.remove();
    await pc.remove();
    for (const net of nets) await net.remove();
  });

  const password = randomBytes(18).toString("base64url");
  const llmKey = `orchestrator-secret-${randomBytes(12).toString("hex")}`;
  await orch.background("cd /p2w && exec node e2e/remote/orchestrator.ts", "/tmp/orchestrator.log", {
    user: "root",
    // Idle sessions stop after 15 s (not 10 min), on the PC too: the update waits for that.
    env: { P2W_HOST: "0.0.0.0", P2W_PORT: String(WEB_PORT), P2W_PASSWORD: password, P2W_PUBLIC_PORT: "off", P2W_IDLE_TIMEOUT_MS: "15000", PI_OFFLINE: "1", P2W_E2E_LLM_KEY: llmKey },
  });
  await pc.sh(`mkdir -p ${PROJECT}`, PC);
  await pc.background("exec node /p2w/e2e/remote/pc-llm.ts", "/tmp/pc-llm.log", PC);

  const orchAddress = await orch.ip(orchNet.name);
  const base = `http://${orchAddress}:${WEB_PORT}`;
  const authorization = `Basic ${Buffer.from(`pi:${password}`).toString("base64")}`;
  const call: Call = (path, body, method) =>
    fetch(`${base}${path}`, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: { authorization, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  await until(async () => (await call("/api/remote").catch(() => undefined))?.status === 200, "the orchestrator", 60_000).catch(async (error: Error) => {
    throw new Error(`${error.message}\n${await logs()}`);
  });
  return { orch, pc, orchAddress, pcNetwork: pcNet!.name, pcAddress: await pc.ip(pcNet!.name), call, password, llmKey, logs };
}

/** Whether `from` reaches host:port over TCP within 3 s. */
async function reaches(from: Machine, host: string, port: number): Promise<boolean> {
  const script = `const s=require("net").connect(${port},${JSON.stringify(host)});s.on("connect",()=>process.exit(0));s.on("error",()=>process.exit(1));setTimeout(()=>process.exit(1),3000)`;
  return (await from.exec(["node", "-e", script])).code === 0;
}

/** The PC's runner status (`pi2web-runner status`, over its local socket). */
const runnerStatus = async (s: Site) => (await s.pc.exec([LAUNCHER, "status"], PC)).stdout;

async function remoteView(s: Site): Promise<any> {
  return json(s.call("/api/remote"));
}

const device = (s: Site, id: string, check: (d: any) => boolean, what: string, ms = 120_000) =>
  until(async () => (await remoteView(s)).devices.find((d: any) => d.id === id && d.online && d.runner && check(d)), what, ms);

async function openInvitation(s: Site): Promise<{ id: string; invitation: string }> {
  return json(s.call("/api/remote/invitations", { minutes: 5 }));
}

/** Waits for the PC's pairing request, compares the codes as a person would, and confirms it. */
async function confirmPairing(s: Site, invitationId: string, pairing: Promise<{ code: number | null; stdout: string; stderr: string }>, from: string): Promise<string> {
  const pending = await until(async () => (await remoteView(s)).invitations.find((i: any) => i.id === invitationId)?.pending, "the pairing request", 60_000);
  assert.equal(pending.name, "Build box");
  assert.equal(pending.address, from);
  const { deviceId } = await json(s.call(`/api/remote/invitations/${invitationId}/confirm`, {}));
  const done = await pairing;
  assert.equal(done.code, 0, done.stdout + done.stderr);
  const shown = /Verification code: ([\d ]+)/.exec(done.stdout)?.[1]?.replace(/\s+/g, "");
  assert.equal(shown, pending.verification.replace(/\s+/g, ""), "the same code on both sides");
  return deviceId;
}

/**
 * Settings › Remote › WireGuard as a person would use it: on, the orchestrator's tunnel up with its file; the
 * PC's runner is installed (not paired) and makes its key; the key becomes a peer, the orchestrator takes in
 * its file again (now with that peer) with the command the page shows, and the PC's file from the setup line
 * brings the PC's end up. The PC's private key never leaves the PC.
 */
async function wireguard(s: Site, older: Buffer): Promise<void> {
  const endpoint = (await must(["port", s.orch.name, "51820/udp"])).trim().split("\n")[0]!;
  const settings = { enabled: true, network: "10.77.0.0/24", listenPort: 51820, endpoint };
  assert.equal((await s.call("/api/remote/wireguard", settings, "PUT")).status, 200);
  const orchConfig = async () => {
    const text = await (await s.call("/api/remote/wireguard/config")).text();
    await s.orch.sh("mkdir -p /etc/wireguard && umask 077 && cat > /etc/wireguard/p2w0.conf", { user: "root", input: text });
    return text;
  };
  await orchConfig();
  await s.orch.sh("wg-quick up /etc/wireguard/p2w0.conf", { user: "root", env: WG_ENV });
  // The listener binds the tunnel address once it is up (it tries again every 30 s).
  await until(async () => (await remoteView(s)).wireguard.listening, "the listener on the tunnel", 45_000);

  await s.pc.sh(`cat > ${PC_HOME}/install-runner.sh`, { ...PC, input: older });
  const installed = await s.pc.sh(`sh ${PC_HOME}/install-runner.sh --no-service`, { ...PC, env: PC_ENV });
  assert.match(installed, /pi2web-runner 0\.0\.1-old is installed/);
  const key = await s.pc.sh(`${LAUNCHER} wireguard key`, PC);
  const publicKey = /[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=/.exec(key)?.[0];
  assert.ok(publicKey, key);
  const { peer, line } = await json(s.call("/api/remote/wireguard/peers", { name: "Build box", publicKey }));
  assert.equal(peer.address, "10.77.0.2");

  // The running tunnel takes in the new peer: the file again, and the page's command (RemoteWireGuard.tsx).
  const config = await orchConfig();
  assert.ok(config.includes(`PublicKey = ${publicKey}`), config);
  await s.orch.sh("cd /etc/wireguard && bash -c 'wg syncconf p2w0 <(wg-quick strip ./p2w0.conf)'", { user: "root", env: WG_ENV });
  await s.pc.sh(`${LAUNCHER} wireguard setup '${line}'`, PC);
  await s.pc.sh(`wg-quick up ${RUNNER_DIR}/p2w0.conf`, { user: "root", env: WG_ENV });
  await until(async () => (await s.pc.exec(["ping", "-c", "1", "-W", "1", "10.77.0.1"])).code === 0, "the tunnel", 30_000);

  const privateKey = (await s.pc.sh(`cat ${RUNNER_DIR}/wireguard.key`, PC)).trim();
  assert.ok(!line.includes(privateKey) && !config.includes(privateKey));
  assert.equal((await s.orch.exec(["grep", "-rlF", "--", privateKey, "/root", "/etc/wireguard"])).code, 1, "the PC's key is not on the orchestrator");
}

/** Pairs the PC (in one step with install-runner.sh in the LAN, with `pair` over the tunnel) and runs it as a service. */
async function pair(s: Site, topology: "lan" | "wireguard", older: Buffer): Promise<string> {
  const { id, invitation } = await openInvitation(s);
  const args = ["--folder", PROJECT, "--name", "Build box"];
  let pairing;
  if (topology === "lan") {
    await s.pc.sh(`cat > ${PC_HOME}/install-runner.sh`, { ...PC, input: older });
    pairing = s.pc.exec(["sh", `${PC_HOME}/install-runner.sh`, ...args, "--no-service"], { ...PC, env: PC_ENV, timeoutMs: 120_000, input: Buffer.from(`${invitation}\n`) });
  } else {
    pairing = s.pc.exec([LAUNCHER, "pair", ...args], { ...PC, env: PC_ENV, timeoutMs: 120_000, input: Buffer.from(`${invitation}\n`) });
  }
  // In the LAN the PC pairs from its address there, else through the tunnel.
  const deviceId = await confirmPairing(s, id, pairing, topology === "lan" ? s.pcAddress : "10.77.0.2");
  // The service: started again after every exit but 0, like systemd's Restart=on-failure.
  await s.pc.background(`while :; do ${LAUNCHER} start; code=$?; echo "runner exited: $code"; [ $code -eq 0 ] && break; sleep 0.2; done`, "/tmp/runner.log", {
    ...PC,
    env: { ...PC_ENV, P2W_RUNNER_SERVICE: "docker" },
  });
  return deviceId;
}

/** The PC's sandboxed shell, through a session led from the orchestrator. */
async function sessionOnThePc(t: TestContext, s: Site, deviceId: string): Promise<void> {
  const cwd = `/@remote/${deviceId}${PROJECT}`;
  assert.equal((await json(s.call("/api/cwd/validate", { cwd }))).cwd, cwd);
  const { sessionId } = await json(s.call("/api/agent/new", { cwd, type: "ensure_session" }));
  assert.ok(sessionId.startsWith(`remote.${deviceId}.`), sessionId);
  const stream = await events(s.call, sessionId);
  t.after(() => stream.close());
  await s.call(`/api/agent/${sessionId}`, { type: "prompt", message: "Run the check." });
  await until(() => stream.seen.some((e) => e.type === "agent_end"), "the session's answer", 120_000);
  const shell = stream.seen.find((e) => e.type === "tool_execution_end" && e.toolName === "bash");
  assert.ok(shell, JSON.stringify(stream.seen.map((e) => e.type)));
  assert.equal(shell.isError, false, JSON.stringify(shell.result));
  assert.equal((await s.pc.sh(`cat ${PROJECT}/note.txt`, PC)).trim(), "inside");
  // The sandbox hides the home folder behind a throwaway one: the write outside the folder never reaches the disk.
  assert.equal((await s.pc.exec(["test", "-e", `${PC_HOME}/escape.txt`])).code, 1, "the sandbox kept the shell in the folder");
  const said = stream.seen.filter((e) => e.type === "message_end" && e.message?.role === "assistant").map((e) => JSON.stringify(e.message.content)).join("");
  assert.ok(said.includes("Check done."), said);
  const row = await until(async () => (await json(s.call("/api/sessions?force=1"))).sessions.find((r: any) => r.id === sessionId && r.messageCount > 0), "the session in the list");
  assert.deepEqual(row.remote, { deviceId, deviceName: "Build box", online: true });
}

const toolEnd = (seen: any[]) => seen.find((e) => e.type === "tool_execution_end" && e.toolName === "remote_task");

/** Delegation, with the PC's network cut in the middle of the run and restored. */
async function delegationAcrossACut(t: TestContext, s: Site): Promise<void> {
  const { sessionId: parent } = await json(s.call("/api/agent/new", { cwd: "/root", type: "ensure_session" }));
  const stream = await events(s.call, parent);
  t.after(() => stream.close());
  const { data: tools } = await json(s.call(`/api/agent/${parent}`, { type: "get_tools" }));
  assert.equal(tools.find((entry: any) => entry.name === "remote_task")?.active, true);
  await s.call(`/api/agent/${parent}`, { type: "prompt", message: "Delegate the parts." });

  const running = () => json(s.call("/api/agent/running"));
  const remoteId: string = await until(async () => (await running()).runningSessionIds.find((id: string) => id.startsWith("remote.")), "the remote run", 60_000);
  const remote = await events(s.call, remoteId);
  t.after(() => remote.close());
  await until(() => remote.seen.some((e) => e.type === "message_update"), "the remote run to stream", 60_000);

  // The PC loses its network: its run goes on with its own model and ends there.
  await must(["network", "disconnect", s.pcNetwork, s.pc.name]);
  const pcSession = remoteId.split(".").at(-1)!;
  await until(async () => new RegExp(`${pcSession}\\s+idle`).test(await runnerStatus(s)), "the run to end on the PC", 60_000);
  assert.equal(toolEnd(stream.seen), undefined, "no result while the PC is away");
  // The orchestrator notices the silence (ping timeout), marks the session and keeps the delegating one waiting.
  const marked = await until(async () => {
    const answer = await running();
    return answer.remoteDisconnectedSessionIds.includes(remoteId) ? answer : undefined;
  }, "the session marked as disconnected", 90_000);
  assert.ok(marked.runningSessionIds.includes(parent));
  assert.match(await runnerStatus(s), /Connection: (?!connected)/);

  await must(["network", "connect", "--ip", s.pcAddress, s.pcNetwork, s.pc.name]);
  const end = await until(() => toolEnd(stream.seen), "the delegation's result after the reconnect", 240_000);
  assert.equal(end.isError, false);
  const text = (end.result?.content ?? []).map((part: any) => part.text ?? "").join("");
  assert.match(text, /^Remote task on Build box \(.*\) completed\./);
  assert.ok(text.includes(PIECES.join("").trim()), text);
  await until(() => stream.seen.some((e) => e.type === "agent_end"), "the delegating session's answer", 60_000);
  // The session's channel may be back a moment before the control channel; then the mark goes.
  await until(async () => !(await running()).remoteDisconnectedSessionIds.includes(remoteId), "the mark to go", 60_000);
}

/** A PC session on the orchestrator's models: the answer comes from there, the key never reaches the PC. */
async function orchestratorModels(t: TestContext, s: Site, deviceId: string): Promise<void> {
  assert.equal((await s.call(`/api/remote/devices/${deviceId}/models`, { mode: "orchestrator" }, "PUT")).status, 200);
  const { sessionId } = await json(s.call("/api/agent/new", { cwd: `/@remote/${deviceId}${PROJECT}`, type: "ensure_session" }));
  const stream = await events(s.call, sessionId);
  t.after(() => stream.close());
  await s.call(`/api/agent/${sessionId}`, { type: "prompt", message: "Who answers?" });
  const end = await until(() => stream.seen.find((e) => e.type === "message_end" && e.message?.role === "assistant"), "the answer", 120_000);
  assert.ok(JSON.stringify(end.message.content).includes("Answered by the orchestrator's model."), JSON.stringify(end.message));
  const found = await s.pc.exec(["grep", "-rl", "--", s.llmKey, PC_HOME, "/tmp"]);
  assert.equal(found.code, 1, `the key is on the PC: ${found.stdout}`);
}

/** The update: refused while maintenance is off, then staged, restarted on trial, confirmed. */
async function update(s: Site, deviceId: string): Promise<void> {
  const current: string = (await remoteView(s)).maintenance.runner;
  // An update waits for the PC's sessions to end (T12.7/5): idle ones stop.
  await device(s, deviceId, (d) => d.runner.sessions === 0, "the PC's sessions to stop", 90_000);
  const off = await s.call(`/api/remote/devices/${deviceId}/update`, { target: "runner" });
  assert.equal(off.status, 409);
  assert.match(((await off.json()) as any).error, /Remote maintenance is off/);
  await s.pc.sh(`${LAUNCHER} maintenance on`, PC);
  await device(s, deviceId, (d) => d.runner.rights.maintenance === true, "the switch in the status");
  const res = await s.call(`/api/remote/devices/${deviceId}/update`, { target: "runner" });
  const result: any = await res.json();
  assert.equal(res.status, 200, JSON.stringify(result));
  assert.equal(result.exitCode, 0, result.output);
  assert.equal(result.restart, true);
  assert.equal(result.version, current);
  const after = await device(s, deviceId, (d) => d.runner.software === current, "the new version", 180_000);
  assert.deepEqual(after.runner.install, { installed: true, service: true, failedUpdate: null });
  assert.equal((await s.pc.sh(`readlink ${PC_HOME}/.local/share/pi2web-runner/current`, PC)).trim(), `versions/${current}`);
  assert.match((await s.pc.sh("cat /tmp/runner.log")), /runner exited: 75/);
}

async function scenario(t: TestContext, topology: "lan" | "wireguard"): Promise<void> {
  const s = await site(t, topology);
  try {
    const older = runnerScript("install-runner.sh", buildRunnerArchive({ version: "0.0.1-old" })).bytes;
    if (topology === "wireguard") {
      // Separate networks: the PC reaches neither of the orchestrator's TCP ports directly.
      assert.equal(await reaches(s.pc, s.orchAddress, WEB_PORT), false);
    }
    assert.equal((await s.call("/api/remote/settings", { enabled: true, host: s.orchAddress, port: REMOTE_PORT, pairingPort: PAIRING_PORT }, "PUT")).status, 200);
    if (topology === "wireguard") await wireguard(s, older);
    const deviceId = await pair(s, topology, older);
    const paired = await device(s, deviceId, (d) => d.runner.software === "0.0.1-old", "the paired runner");
    assert.deepEqual(paired.runner.install, { installed: true, service: true, failedUpdate: null });
    assert.deepEqual(paired.runner.folders, [PROJECT]);
    assert.equal(paired.runner.rights.sandbox, true);
    if (topology === "wireguard") {
      assert.match(await runnerStatus(s), new RegExp(`Orchestrator: 10\\.77\\.0\\.1:${REMOTE_PORT}`));
      assert.equal(await reaches(s.pc, s.orchAddress, REMOTE_PORT), false);
    }

    await sessionOnThePc(t, s, deviceId);
    await delegationAcrossACut(t, s);
    await orchestratorModels(t, s, deviceId);
    await update(s, deviceId);
  } catch (error) {
    (error as Error).message += `\n${await s.logs()}`;
    throw error;
  }
}

test("remote E2E in one LAN: pairing, session, delegation across a cut, the orchestrator's models, update", { skip, timeout: 900_000 }, (t) => scenario(t, "lan"));

test("remote E2E through WireGuard between separate networks: the same", { skip, timeout: 900_000 }, (t) => scenario(t, "wireguard"));
