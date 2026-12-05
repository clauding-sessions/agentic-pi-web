// A small ustar writer for the runner archive (archive.ts): files, folders
// and symlinks, sorted, with a fixed owner and time, so the same content
// always gives the same bytes and the same SHA-256. Unpacked on the remote PC
// by the system's `tar` (GNU tar on Linux, bsdtar on macOS).

export interface TarEntry {
  /** A relative path with `/`, no `..`. */
  path: string;
  type: "file" | "dir" | "symlink";
  data?: Uint8Array;
  /** The target of a symlink. */
  target?: string;
  executable?: boolean;
}

const BLOCK = 512;
/** 2026-01-01T00:00:00Z: a fixed time for every entry. */
const MTIME = 1_767_225_600;

function octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

function put(header: Buffer, offset: number, width: number, text: string): void {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > width) throw new Error(`Tar field too long: ${text}`);
  bytes.copy(header, offset);
}

/** ustar splits a long path into prefix (155) and name (100) at a slash. */
function splitPath(path: string): { prefix: string; name: string } {
  if (Buffer.byteLength(path) <= 100) return { prefix: "", name: path };
  for (let i = path.length - 1; i > 0; i--) {
    if (path[i] !== "/") continue;
    const prefix = path.slice(0, i);
    const name = path.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100 && name) return { prefix, name };
  }
  throw new Error(`Path too long for the archive: ${path}`);
}

function header(entry: TarEntry, size: number): Buffer {
  if (entry.path.startsWith("/") || entry.path.split("/").includes("..")) throw new Error(`Unsafe archive path: ${entry.path}`);
  const h = Buffer.alloc(BLOCK);
  const { prefix, name } = splitPath(entry.type === "dir" ? `${entry.path}/` : entry.path);
  put(h, 0, 100, name);
  put(h, 100, 8, octal(entry.type === "dir" || entry.executable ? 0o755 : entry.type === "symlink" ? 0o777 : 0o644, 8));
  put(h, 108, 8, octal(0, 8));
  put(h, 116, 8, octal(0, 8));
  put(h, 124, 12, octal(size, 12));
  put(h, 136, 12, octal(MTIME, 12));
  h.fill(0x20, 148, 156);
  put(h, 156, 1, entry.type === "dir" ? "5" : entry.type === "symlink" ? "2" : "0");
  if (entry.type === "symlink") put(h, 157, 100, entry.target ?? "");
  put(h, 257, 6, "ustar\0");
  put(h, 263, 2, "00");
  put(h, 345, 155, prefix);
  let sum = 0;
  for (const byte of h) sum += byte;
  put(h, 148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return h;
}

/** The archive's bytes (uncompressed), entries in path order. */
export function writeTar(entries: TarEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const entry of [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const data = entry.type === "file" ? Buffer.from(entry.data ?? new Uint8Array()) : Buffer.alloc(0);
    parts.push(header(entry, data.length), data);
    const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}
