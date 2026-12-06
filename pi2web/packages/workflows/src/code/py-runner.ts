// The Code node's Python runner (04 §4): one subprocess per execution of the node,
// `python3 -I -X utf8 -u -c <runner>` in an empty temporary folder, in the OS sandbox where there
// is one (code-sandbox.ts, T11.1/3); limits through `resource.setrlimit` and a wall-clock SIGKILL.
// One JSON line in, the result as a `__PI_RESULT__` line out (run-child.ts).

import { spawnSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { WorkflowError } from "../errors.ts";
import { installationDir } from "./code-sandbox.ts";
import { RESULT_PREFIX, runInChild, type CodeRun } from "./run-child.ts";

const RUNNER = String.raw`
import sys, json, os, traceback, builtins, math
task = json.loads(sys.stdin.readline())
try:
    import resource
    def _limit(kind, value):
        try:
            resource.setrlimit(kind, (value, value))
        except Exception:
            pass
    _limit(resource.RLIMIT_AS, 512 * 1024 * 1024)
    _limit(resource.RLIMIT_CPU, int(math.ceil(task["timeoutMs"] / 1000)) + 1)
    _limit(resource.RLIMIT_NOFILE, 64)
    if hasattr(resource, "RLIMIT_NPROC"):
        _limit(resource.RLIMIT_NPROC, 0)
except ImportError:
    pass

real_stdout = sys.stdout
lines = []
class _Console:
    def __init__(self):
        self.buffer = ""
    def write(self, text):
        self.buffer += text
        while "\n" in self.buffer:
            line, self.buffer = self.buffer.split("\n", 1)
            if len(lines) < 200:
                lines.append(line[:2048])
        return len(text)
    def flush(self):
        pass
console = _Console()
sys.stdout = console

class _Items:
    def __init__(self, items, index=0):
        self._items = items
        self._index = index
    def all(self):
        return self._items
    def first(self):
        return self._items[0] if self._items else None
    def last(self):
        return self._items[-1] if self._items else None
    @property
    def item(self):
        return self._items[min(self._index, len(self._items) - 1)] if self._items else None

context = task["context"]
def _node(name):
    if name not in context["outputs"]:
        raise KeyError("Node '%s' has not run (or did not output data)" % name)
    return _Items(context["outputs"][name])

source = "def __pi_main(_input, _json, _items, _node, _vars, _workflow, _execution, _now, _itemIndex):\n"
source += "".join("    " + line + "\n" for line in task["code"].split("\n"))
source += "    return None\n"
def emit(payload):
    if console.buffer:
        console.write("\n")
    payload["console"] = lines
    real_stdout.write("${RESULT_PREFIX}" + json.dumps(payload, default=str) + "\n")
    real_stdout.flush()
try:
    namespace = {"__builtins__": builtins}
    exec(compile(source, "Code", "exec"), namespace)
except SyntaxError as error:
    emit({"error": {"code": "code_syntax_error", "message": "%s (line %s)" % (error.msg, (error.lineno or 2) - 1)}})
    sys.exit(0)
main = namespace["__pi_main"]
items = task["items"]
try:
    if task["mode"] == "runOnceForEachItem":
        result = []
        for index, item in enumerate(items):
            result.append(main(_Items(items, index), item.get("json", {}), items, _node, context["vars"], context["workflow"], context["execution"], context["now"], index))
    else:
        result = main(_Items(items), items[0].get("json", {}) if items else {}, items, _node, context["vars"], context["workflow"], context["execution"], context["now"], 0)
    emit({"result": result})
except MemoryError:
    emit({"error": {"code": "code_memory_exceeded", "message": "The code used more memory than allowed (512 MB)"}})
except Exception as error:
    trace = traceback.extract_tb(error.__traceback__)
    line = next((frame.lineno - 1 for frame in reversed(trace) if frame.filename == "Code"), None)
    for entry in traceback.format_exception(type(error), error, error.__traceback__)[-6:]:
        console.write(entry)
    emit({"error": {"code": "code_runtime_error", "message": "%s: %s%s" % (type(error).__name__, error, " [line %s]" % line if line else "")}})
`;

export function pythonInterpreter(environment: NodeJS.ProcessEnv = process.env): string {
  return environment.P2W_WORKFLOW_PYTHON?.trim() || "python3";
}

let availability: { ok: boolean; version?: string; reason?: string } | undefined;

/** 04 §4: Python ≥ 3.10 or `python_unavailable`. Checked once per process. */
export function pythonAvailability(): { ok: boolean; version?: string; reason?: string } {
  if (availability) return availability;
  try {
    const probe = spawnSync(pythonInterpreter(), ["--version"], { encoding: "utf8", timeout: 5000 });
    const match = /Python (\d+)\.(\d+)/.exec(`${probe.stdout}${probe.stderr}`);
    if (!match) availability = { ok: false, reason: "Python is not installed on this server" };
    else if (Number(match[1]) < 3 || (Number(match[1]) === 3 && Number(match[2]) < 10)) availability = { ok: false, version: `${match[1]}.${match[2]}`, reason: `Python ${match[1]}.${match[2]} is too old (3.10 or later)` };
    else availability = { ok: true, version: `${match[1]}.${match[2]}` };
  } catch {
    availability = { ok: false, reason: "Python is not installed on this server" };
  }
  return availability;
}

export interface PythonTask {
  code: string;
  mode: "runOnceForAllItems" | "runOnceForEachItem";
  items: { json: unknown }[];
  context: Record<string, unknown>;
  /** Whether the code may reach the network (the sandbox's; without one it always can). */
  network?: boolean;
}

/** The interpreter's absolute path: inside the sandbox the home (pyenv, ~/.local) is not on the way. */
function interpreterPath(name: string): string {
  if (isAbsolute(name)) return name;
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // next
    }
  }
  return name;
}

export async function runPython(task: PythonTask, timeoutMs: number, signal: AbortSignal): Promise<CodeRun> {
  const available = pythonAvailability();
  if (!available.ok) throw new WorkflowError("python_unavailable", available.reason ?? "Python is not available");
  const python = interpreterPath(pythonInterpreter());
  return runInChild({
    command: [python, "-I", "-X", "utf8", "-u", "-c", RUNNER],
    network: task.network ?? false,
    readable: [installationDir(python)],
    input: { code: task.code, mode: task.mode, items: task.items, context: task.context, timeoutMs },
    timeoutMs,
    signal,
    unavailable: "Python could not start",
    stopped: (code, killedBy, stderr) => killedBy === "SIGKILL" || killedBy === "SIGXCPU" || /MemoryError|Cannot allocate/i.test(stderr)
      ? new WorkflowError("code_memory_exceeded", "The code used more memory or CPU time than allowed")
      : new WorkflowError("code_runtime_error", `Python stopped (exit ${String(code ?? killedBy)}): ${stderr.trim().split("\n").pop() ?? ""}`),
  });
}
