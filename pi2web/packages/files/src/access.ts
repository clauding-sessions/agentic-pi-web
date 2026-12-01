// The allow-list of folders the file routes may reach (S7, PLAN §8 E18).
//
// What it is: the folders the user works in. The session list's folders and
// their project roots, plus folders the user picked in this server's life
// (`grant()`: a chosen project folder, a worktree, a link target the user
// allowed). Every path is checked against it twice, lexically and after
// resolving links, and a `..` segment is refused outright.
//
// What it is not: a sandbox, or a limit on the logged-in user. That user can
// pick any folder, and pi itself runs `bash` with the user's rights. The list
// keeps a request on the folders being worked in, so a path from a transcript,
// a link committed to a cloned repository or a mistyped URL does not open
// `~/.ssh`. The boundary against everyone else is the login and the request
// guard in front of every route.
import { hasParentDirectorySegment, isExistingPathWithinRoots, isPathWithinRoots } from "./paths.ts";

const ROOTS_TTL_MS = 5_000;

/** Folders granted by the user for this server's life. One per process, shared by the modules. */
export class RootGrants {
  private readonly roots = new Set<string>();
  private version = 0;

  grant(root: string): void {
    if (!root.startsWith("/") || this.roots.has(root)) return;
    this.roots.add(root);
    this.version++;
  }

  list(): string[] {
    return [...this.roots];
  }

  get revision(): number {
    return this.version;
  }
}

export const processGrants = new RootGrants();

export class FileAccess {
  private cached: { roots: Set<string>; until: number; revision: number } | undefined;
  private readonly baseRoots: () => Promise<Iterable<string>>;
  private readonly grants: RootGrants;

  /** `baseRoots`: the folders of the session list (asked at most every 5 s). */
  constructor(baseRoots: () => Promise<Iterable<string>>, grants: RootGrants = processGrants) {
    this.baseRoots = baseRoots;
    this.grants = grants;
  }

  async roots(): Promise<Set<string>> {
    const now = Date.now();
    const cached = this.cached;
    if (cached && cached.until > now && cached.revision === this.grants.revision) return cached.roots;
    const roots = new Set<string>();
    for (const root of await this.baseRoots()) if (root.startsWith("/")) roots.add(root);
    for (const root of this.grants.list()) roots.add(root);
    this.cached = { roots, until: now + ROOTS_TTL_MS, revision: this.grants.revision };
    return roots;
  }

  grant(root: string): void {
    this.grants.grant(root);
  }

  /** Lexical check only: for a path that may not exist yet. */
  async allows(target: string): Promise<boolean> {
    return target.startsWith("/") && !hasParentDirectorySegment(target) && isPathWithinRoots(target, await this.roots());
  }

  /** The check that grants access to an existing path: inside a root after resolving links. */
  async allowsExisting(target: string): Promise<boolean> {
    return target.startsWith("/") && (await isExistingPathWithinRoots(target, await this.roots()));
  }
}
