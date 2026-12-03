// pi opens a browser on the server's desktop when it signs in (`pi mcp login`,
// `pi auth login`); Pi2Web's panels open the page in the user's own browser
// instead. A directory with an `xdg-open` and an `open` that do nothing goes
// first on that pi's PATH.
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function quietBrowserDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "p2w-noopen-"));
  for (const name of ["xdg-open", "open"]) {
    await writeFile(join(dir, name), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    await chmod(join(dir, name), 0o700);
  }
  return dir;
}
