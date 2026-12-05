// Settings › Permissions: the rules as the page edits them, with pi2web's defaults beside them.
import { DEFAULT_SETTINGS, type PermissionSettings, type PermissionStore } from "@pi2web/permissions";

export class PermissionSettingsService {
  readonly #store: PermissionStore;

  constructor(store: PermissionStore) {
    this.#store = store;
  }

  async read() {
    const stored = await this.#store.read();
    return { settings: stored.settings, defaults: DEFAULT_SETTINGS, ...(stored.unreadable ? { unreadable: true } : {}) };
  }

  /** Replaces the rules; answers like `read`. */
  async replace(settings: PermissionSettings) {
    await this.#store.write(settings);
    return this.read();
  }
}
