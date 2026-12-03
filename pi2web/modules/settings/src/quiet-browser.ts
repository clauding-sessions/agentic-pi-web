// pi opens a browser for a sign-in on the machine it runs on: the server.
// Pi2Web opens the page in the user's own browser instead, so `xdg-open` and
// `open` that do nothing come first on pi's PATH (MCP sign-in, provider login).
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A fresh folder with a `xdg-open` and an `open` that do nothing; the caller removes it. */
export async function quietBrowserDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "p2w-noopen-"));
  for (const name of ["xdg-open", "open"]) {
    await writeFile(join(dir, name), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    await chmod(join(dir, name), 0o700);
  }
  return dir;
}
