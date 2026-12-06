import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

// A deleted session leaves the main chat (useSessionLifecycle); a side chat's own end and
// delete go through useSideChats; AppShell wires the chat's report of an ended session.
const lifecycleSource = await readFile(new URL("./useSessionLifecycle.ts", import.meta.url), "utf8");
const sideChatsSource = await readFile(new URL("./useSideChats.ts", import.meta.url), "utf8");
const shellSource = await readFile(new URL("../../components/AppShell.tsx", import.meta.url), "utf8");
const { agentTabId } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("@/lib/files/file-tab-state.ts");

function handleSessionDeletedBody() {
  const start = lifecycleSource.indexOf("  const handleSessionDeleted = useCallback");
  const end = lifecycleSource.indexOf("\n  return { handleSessionCreated", start);
  assert.notEqual(start, -1, "handleSessionDeleted callback not found");
  assert.notEqual(end, -1, "the hook's return not found after handleSessionDeleted");
  return lifecycleSource.slice(start, end);
}

// Runs the actual callback in a vm sandbox. `capturedSelectedSession` models
// the stale state the closure captured at the delete click; `active` is what
// the render-synced ref holds when the DELETE finally completes.
function runHandleSessionDeleted(capturedSelectedSession, active) {
  const state = {
    setSelectedSession: [],
    setNewSessionCwd: [],
    newSessionDraftId: null,
    sessionKey: 0,
    routerReplaced: null,
    refreshBumped: false,
  };
  const context = vm.createContext({
    randomId: () => globalThis.crypto.randomUUID(),
    window: { location: { pathname: "/", search: "" } },
    router: { replace: (url) => { state.routerReplaced = url; } },
    capturedSelectedSession,
    selectedSession: capturedSelectedSession, // the stale closure value, if the code reads it
    selectedSessionRef: { current: active },
    activeNewSessionDraftKeyRef: { current: null },
    invalidateWorkspaceRestore() {},
    clearTabOpenSession() {},
    setRefreshKey: () => { state.refreshBumped = true; },
    setNewSessionDraftId: (id) => { state.newSessionDraftId = id; },
    setSelectedSession: (value) => { state.setSelectedSession.push(value); },
    setNewSessionCwd: (value) => { state.setNewSessionCwd.push(value); },
    setSessionKey: (fn) => { state.sessionKey = fn(state.sessionKey); },
    clearSessionView() {},
    closeSessionPanels() {},
    useCallback: (callback) => callback,
    agentTabId,
  });
  vm.runInContext(stripTypeScriptTypes(`${handleSessionDeletedBody()}
    handleSessionDeleted("gone-session");
  `), context);
  return state;
}

test("an extension's session end leaves the session and closes only its panel", () => {
  assert.match(shellSource, /onSessionEnded=\{sideChats\.handleSessionEnded\}/);
  const start = sideChatsSource.indexOf("  const handleSessionEnded = useCallback");
  const end = sideChatsSource.indexOf("  // The Agents switcher's Delete", start);
  const state = { deleted: [], closed: [] };
  const context = vm.createContext({
    useCallback: (callback) => callback,
    agentTabId,
    handleSessionDeleted: (id) => state.deleted.push(id),
    handleCloseFileTab: (id) => state.closed.push(id),
  });
  vm.runInContext(stripTypeScriptTypes(`${sideChatsSource.slice(start, end)}
    handleSessionEnded("side-session");
  `), context);
  assert.deepEqual(state.deleted, ["side-session"]);
  assert.deepEqual(state.closed, ["agent:side-session"]);
});

test("a delete completing after the user navigated away keeps the new chat", () => {
  const deleting = { id: "gone-session", cwd: "/project-a", projectKey: "/project-a" };
  const navigatedTo = { id: "next-session", cwd: "/project-b", projectKey: "/project-b" };
  const state = runHandleSessionDeleted(deleting, navigatedTo);
  assert.equal(state.refreshBumped, true, "sidebar list still refreshes");
  assert.deepEqual(state.setSelectedSession, [], "selection is untouched");
  assert.deepEqual(state.setNewSessionCwd, [], "no empty composer");
  assert.equal(state.newSessionDraftId, null);
  assert.equal(state.sessionKey, 0, "chat does not remount");
  assert.equal(state.routerReplaced, null, "URL does not move");
});

test("a delete completing while the user is still on it falls back to the empty composer", () => {
  const session = { id: "gone-session", cwd: "/project-a", projectKey: "/project-a" };
  const state = runHandleSessionDeleted(session, session);
  assert.equal(state.refreshBumped, true);
  assert.deepEqual(state.setSelectedSession, [null]);
  assert.deepEqual(state.setNewSessionCwd, ["/project-a"]);
  assert.ok(state.newSessionDraftId);
  assert.equal(state.sessionKey, 1, "chat remounts as a fresh composer");
  assert.equal(state.routerReplaced, `?cwd=${encodeURIComponent("/project-a")}`);
});

test("a side chat's stored draft goes only once its delete succeeded", async () => {
  const start = sideChatsSource.indexOf("  const handleDeleteSideChat = useCallback");
  const end = sideChatsSource.indexOf("\n  }, [", start);
  assert.notEqual(start, -1, "handleDeleteSideChat callback not found");
  for (const refusal of [null, { error: "HTTP 500" }]) {
    const cleared = [];
    const context = vm.createContext({
      useCallback: (callback) => callback,
      agentTabId,
      deleteSideChat: async () => refusal,
      clearDraft: (id) => cleared.push(id),
      handleCloseFileTab() {},
      selectedSessionRef: { current: null },
      handleSelectSession() {},
      setRefreshKey() {},
      handleSessionDeleted() {},
    });
    const handleDeleteSideChat = vm.runInContext(stripTypeScriptTypes(`${sideChatsSource.slice(start, end)}\n  }, []);\nhandleDeleteSideChat`), context);
    const error = await handleDeleteSideChat("side-chat", { id: "main" });
    assert.equal(error, refusal?.error ?? null);
    assert.deepEqual(cleared, refusal ? [] : ["side-chat"]);
  }
});
