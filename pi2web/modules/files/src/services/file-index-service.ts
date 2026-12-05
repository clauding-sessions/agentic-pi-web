// The `@` menu's files: without a query the first files for the page to
// filter; with one, the best matches from the whole listing. The folder must
// be in the file scope, like a listing.
import { checkListableDirectory, checkedAbsolutePath, type FileIndex, type FileScope } from "@pi2web/files";

export class FileIndexService {
  readonly #scope: FileScope;
  readonly #index: FileIndex;

  constructor(scope: FileScope, index: FileIndex) {
    this.#scope = scope;
    this.#index = index;
  }

  async files(cwd: string, query: string | undefined) {
    const folder = checkedAbsolutePath(cwd);
    await checkListableDirectory(this.#scope, folder);
    return query ? this.#index.search(folder, query) : this.#index.files(folder);
  }
}
