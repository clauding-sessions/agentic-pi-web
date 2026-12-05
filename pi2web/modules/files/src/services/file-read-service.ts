// Reading inside the file scope: a folder's entries, a file opened for its
// body, a file watched for changes. Every path is checked against the scope
// first (@pi2web/files).
import { checkListableDirectory, checkWatchable, listDirectory, openFileForRead, watchFile, type FileScope, type HiddenReasons } from "@pi2web/files";

export class FileReadService {
  readonly #scope: FileScope;
  readonly #hiddenReasons: HiddenReasons;

  constructor(scope: FileScope, hiddenReasons: HiddenReasons) {
    this.#scope = scope;
    this.#hiddenReasons = hiddenReasons;
  }

  async list(directory: string, showHidden: boolean) {
    await checkListableDirectory(this.#scope, directory);
    const entries = await listDirectory(directory, { showHidden, hiddenReasons: this.#hiddenReasons, realRoots: await this.#scope.realRoots() });
    return { entries, path: directory };
  }

  /** The caller closes the handle. */
  open(filePath: string) {
    return openFileForRead(this.#scope, filePath);
  }

  async checkWatchable(filePath: string): Promise<void> {
    await checkWatchable(this.#scope, filePath);
  }

  /** Starts watching a file `checkWatchable` allowed; answers the function that stops it. Throws when the watch cannot start. */
  watch(filePath: string, onChange: Parameters<typeof watchFile>[1], onEnd: () => void): () => void {
    return watchFile(filePath, onChange, onEnd);
  }
}
