// The allowed folders (S7). What they mean is written down in
// docs/file-access.md: they decide which folders the web UI's file routes
// reach, for the browser. They are no boundary for pi, which runs as the same
// user, and no boundary against whoever is logged in, who controls pi.
//
// The set is the folders of pi's sessions and their project roots (`base`),
// plus folders the operator chose in this server run (a new session's folder,
// a linked folder's target). Those last only until the server stops.
import { resolve } from "node:path";

const DEFAULT_TTL_MS = 5_000;

export class FileRoots {
  readonly #base: () => Promise<Iterable<string>>;
  readonly #ttlMs: number;
  readonly #chosen = new Set<string>();
  #cached: { roots: Set<string>; expiresAt: number } | undefined;
  #pending: Promise<Set<string>> | undefined;

  constructor(base: () => Promise<Iterable<string>>, options: { ttlMs?: number } = {}) {
    this.#base = base;
    this.#ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  }

  /** Adds a folder the operator chose; it stays allowed until the server stops. */
  allow(root: string): void {
    const absolute = resolve(root);
    this.#chosen.add(absolute);
    this.#cached?.roots.add(absolute);
  }

  /** The current roots, reused for a few seconds: every file request asks. */
  async get(): Promise<Set<string>> {
    const now = Date.now();
    if (this.#cached && this.#cached.expiresAt > now) return this.#cached.roots;
    this.#pending ??= this.#load().finally(() => {
      this.#pending = undefined;
    });
    return this.#pending;
  }

  async #load(): Promise<Set<string>> {
    const roots = new Set<string>();
    for (const root of await this.#base()) {
      if (root.startsWith("/")) roots.add(resolve(root));
    }
    for (const root of this.#chosen) roots.add(root);
    this.#cached = { roots, expiresAt: Date.now() + this.#ttlMs };
    return roots;
  }
}
