// For the file module's tests: a home with pi's session directory, one
// session working in `project` (so `project` is an allowed folder), a folder
// outside it, and the app on the fake pi.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { fakePiTestApp, type Call } from "@pi2web/server/testing";
import { filesModule } from "./index.ts";

export type T = { after(fn: () => unknown): void };

export interface Fixture {
  home: string;
  project: string;
  outside: string;
  call: Call;
  /** Writes a session (in pi's directory) with these entries; returns its id. */
  session(id: string, cwd: string, entries?: object[]): string;
}

/** `/api/files/<path>` for an absolute path, each segment encoded as the browser does. */
export const filesUrl = (path: string, query = "") => `/api/files/${path.split("/").filter(Boolean).map(encodeURIComponent).join("/")}${query ? `?${query}` : ""}`;

export function fixture(t: T): Fixture {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-files-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agentDir = join(home, ".pi", "agent");
  const sessionsDir = join(agentDir, "sessions", "--project--");
  mkdirSync(sessionsDir, { recursive: true });
  const project = join(home, "project");
  const outside = join(home, "outside");
  mkdirSync(project);
  mkdirSync(outside);
  const session = (id: string, cwd: string, entries: object[] = []) => {
    const records = [{ type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00.000Z", cwd }, ...entries];
    writeFileSync(join(sessionsDir, `2026-01-01T00-00-00-000Z_${id}.jsonl`), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
    return id;
  };
  session("11111111-1111-4111-8111-111111111111", project);
  const { call, processes } = fakePiTestApp([filesModule], { HOME: home, PI_CODING_AGENT_DIR: agentDir, P2W_STATE_DIR: join(home, "state") });
  t.after(() => processes.closeAll());
  return { home, project, outside, call, session };
}

/** A minimal DOCX (a stored zip) with one paragraph: enough for mammoth. */
export function docx(text: string): Buffer {
  const files: [string, string][] = [
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ["_rels/.rels", '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ["word/document.xml", `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`],
  ];
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.from(content);
    const nameBytes = Buffer.from(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}
