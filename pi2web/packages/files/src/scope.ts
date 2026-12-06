// The folders file access is limited to (S7, PLAN §8 E18). What it means,
// honestly: locally it is a working area, not a security boundary. Whoever is
// logged in can start pi in any folder, and pi runs bash; the list only keeps
// the explorer, uploads and the other writes inside the projects in use, so a
// link committed to a cloned repository (to `~/.ssh`, to `/`) does not open
// them by accident. Single files outside are readable when asked for by path
// (a chat link to `/tmp/run.log`), as pi could read them. On a remote runner
// the same check with `readOutsideRoots: false` is the runner's list of
// allowed folders.
import { isWithin, hasParentSegment, realOrUndefined } from "./paths.ts";

export type RootSource = () => Promise<Iterable<string>>;

export interface ScopeOptions {
  /** Reading one regular file by path is allowed outside the roots (local), or not (runner). */
  readOutsideRoots: boolean;
  /**
   * Folders never reachable, even inside a root (the runner's keys, pi's
   * credentials): a root such as the home must not hand them over.
   */
  denied?: RootSource;
}

export function withinAny(target: string, roots: Iterable<string>): boolean {
  for (const root of roots) if (isWithin(target, root)) return true;
  return false;
}

export class FileScope {
  readonly options: ScopeOptions;
  private readonly source: RootSource;

  constructor(source: RootSource, options: ScopeOptions) {
    this.source = source;
    this.options = options;
  }

  /** The roots as given: absolute, without duplicates. */
  async roots(): Promise<string[]> {
    const out = new Set<string>();
    for (const root of await this.source()) if (root.startsWith("/")) out.add(root);
    return [...out];
  }

  /** The roots that exist, links resolved. Never cached: a link may move between two requests. */
  async realRoots(): Promise<string[]> {
    const real = await Promise.all((await this.roots()).map(realOrUndefined));
    return [...new Set(real.filter((r): r is string => r !== undefined))];
  }

  /** The denied folders that exist, links resolved. */
  async realDenied(): Promise<string[]> {
    if (!this.options.denied) return [];
    const out = new Set<string>();
    for (const dir of await this.options.denied()) {
      const real = dir.startsWith("/") ? await realOrUndefined(dir) : undefined;
      if (real !== undefined) out.add(real);
    }
    return [...out];
  }

  /** Whether a real path lies in a denied folder. */
  async deniedReal(real: string): Promise<boolean> {
    return withinAny(real, await this.realDenied());
  }

  /**
   * Whether an existing `target` lies in a root once links are resolved on
   * both sides; only that grants access, since a link inside one root may lead
   * anywhere. The roots that hold it lexically are tried first.
   */
  async containsExisting(target: string, roots?: readonly string[]): Promise<boolean> {
    if (hasParentSegment(target)) return false;
    const real = await realOrUndefined(target);
    if (real === undefined || (await this.deniedReal(real))) return false;
    const all = roots ?? (await this.roots());
    const ordered = [...all.filter((r) => isWithin(target, r)), ...all.filter((r) => !isWithin(target, r))];
    for (const root of ordered) {
      const realRoot = await realOrUndefined(root);
      if (realRoot !== undefined && isWithin(real, realRoot)) return true;
    }
    return false;
  }

  /** Lexical and canonical: what listing and writing require. */
  async allows(target: string): Promise<boolean> {
    const roots = await this.roots();
    return withinAny(target, roots) && (await this.containsExisting(target, roots));
  }
}
