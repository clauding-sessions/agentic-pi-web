# Measurements: one pi process per session

Task T1.6. Question: what does running every session as its own
`pi --mode rpc` process cost, compared with Pi Web's in-process pi SDK, and
which pi features does the RPC protocol not cover?

## Setup

- Linux x64, 4 vCPUs, 16 GB RAM; Node.js 22.23; pi 1.7.0.
- A local mock model (OpenAI-compatible, `@pi2web/pi-rpc/testing`) answers
  instantly, so the numbers show pi's and Pi2Web's overhead, not a provider's.
- Pi2Web: `node tools/measure.ts 1 5 20` (opens N sessions at once through the
  process manager, then one prompt each).
- In-process SDK (Pi Web's model): a script that creates N sessions with
  `createAgentSession()` in one Node process and prompts each once.

## Results

### One pi process per session (Pi2Web)

| Open sessions | Start, median | Start of all N | Memory per pi (RSS) | Memory total | First token, median |
| --- | --- | --- | --- | --- | --- |
| 1 | 282 ms | 282 ms | 101 MB | 101 MB | 51 ms |
| 5 | 417 ms | 500 ms | 102 MB | 511 MB | 53 ms |
| 20 | 2,100 ms | 2,234 ms | 102 MB | 2,037 MB | 50 ms |

### In-process SDK (Pi Web)

| Open sessions | Start, median | Memory of the whole process | Extra memory per session | First token, median |
| --- | --- | --- | --- | --- |
| 1 | 35 ms | 151 MB | ~4 MB | 95 ms (warm-up) |
| 5 | 9 ms | 166 MB | ~3 MB | 5 ms |
| 20 | 9 ms | 161 MB | < 1 MB | 3 ms |

## Reading the numbers

- **Memory is the real cost.** Each open session costs about 100 MB, the same
  as one pi in a terminal. 20 open sessions take 2 GB, against about 160 MB
  in-process.
- **Start time counts only once per session.** A session's pi starts when the
  session is opened (0.3 s; 2 s for 20 at once on 4 cores) and stays until it
  has been idle for `P2W_IDLE_TIMEOUT_MS` (10 minutes).
- **Latency after start does not matter.** The first token comes about 50 ms
  after the prompt, compared with 0.5 to 2 s for a real provider.
- **The limit keeps memory bounded.** `P2W_MAX_PROCESSES` (default 20) caps
  memory. At the limit, the least recently used idle session stops. A closed
  tab's session stops after the idle timeout.

Typical use, with 1 to 5 sessions open, costs 100 to 500 MB. That is what the
same work costs in pi's terminal UI.

## RPC gaps

| Gap | Result |
| --- | --- |
| `navigate_tree` ("Edit from here") | **Solved.** pi gives extension commands `ctx.navigateTree()`. A bundled bridge extension registers a hidden command, and the server sends it as a `prompt`. Prototype against pi 1.7.0: navigating to the first entry took the session from 5 messages to 1, and the prompt was answered with `disposition: "handled"`. The palette must hide the bridge's commands (T3.2, T7.2). |
| `ctx.ui.custom()` | **Gap.** Pi Web runs extension TUI components in-process and shows them as text lines with keyboard input (`requestExtensionCustomUi` in `lib/rpc-manager.ts`). In RPC mode pi returns `undefined` from `custom()`, so these components do not appear. Extensions that check `ctx.mode` fall back; the others show nothing. The bridge cannot change this, because pi itself answers `custom()`. |
| Other `ctx.ui` calls | `setWorkingMessage`, `setFooter`, `setHeader` and editor components are no-ops in RPC mode. Pi Web did not render them either. |

## Options

1. **Keep one process per session (plan as written).** This keeps
   isolation, the unmodified system pi and no use of pi internals. Memory
   stays bounded by the idle timeout and the limit. For `custom()`, propose
   an RPC extension to pi upstream (render lines, forward key input). Until
   it lands, document the gap.
2. **In-process SDK, loaded from the system pi installation.** Pi2Web would
   import the SDK of the installed `pi` package instead of bundling one.
   Memory and start time are as in Pi Web, and `custom()` keeps working.
   The cost: no isolation (extensions run in the server and can read its
   memory, S6), Pi2Web depends on the SDK's API across pi versions, and the
   main differentiator is gone.
3. **Mixed.** Processes by default; a per-project switch to in-process for
   users with many sessions and little memory. Twice the code paths; not
   recommended.

**Recommendation: option 1.** For pi users the cost matches what they
already accept in the terminal. Isolation and "your pi, unmodified" are what
set Pi2Web apart. The `custom()` gap is worth an upstream proposal, because
every RPC client of pi has it.

## Decision

2026-12-01: option 1. Pi2Web keeps one `pi --mode rpc` process per session.
The upstream proposal for `custom()` is drafted in
[proposals/rpc-custom-ui.md](proposals/rpc-custom-ui.md).

## Session list (T4.1)

`src/sessions.integration.test.ts` writes 500 sessions of 20 messages each
and asks the real app for `/api/sessions`. Same machine as above:

| List | Time |
| --- | --- |
| Cold (no index; every header and file read) | 277 ms |
| Warm (`force=1`; only changed files are read) | 17 ms |

The test fails above 500 ms warm. Like Pi Web's scanner, a warm list reads
only files whose size or time changed; the index lives in Pi2Web's state
directory.
