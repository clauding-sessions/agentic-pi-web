// What extensions show outside dialogs, kept for pages that connect later:
// pi sends `setStatus` and `setWidget` once (often at session_start, before
// any page streams), and RPC's get_state has neither. Pi Web's server kept
// them the same way (`extensionStatuses`, `extensionWidgets` in its state).
import type { UiRequest } from "@pi2web/pi-rpc";

export interface ExtensionWidget {
  key: string;
  lines: string[];
  placement: "aboveEditor" | "belowEditor";
}

/** Notifications kept for the first page, when they came before any page connected. */
const MAX_EARLY_NOTICES = 20;

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : undefined;

export class ExtensionDisplay {
  private readonly statuses = new Map<string, string>();
  private readonly widgets = new Map<string, ExtensionWidget>();
  private earlyNotices: UiRequest[] | undefined = [];

  /** Follows one fire-and-forget request. */
  note(request: UiRequest): void {
    if (request.method === "setStatus" && typeof request.statusKey === "string") {
      if (typeof request.statusText === "string") this.statuses.set(request.statusKey, request.statusText);
      else this.statuses.delete(request.statusKey);
    } else if (request.method === "setWidget" && typeof request.widgetKey === "string") {
      const lines = strings(request.widgetLines);
      if (!lines) this.widgets.delete(request.widgetKey);
      else {
        const placement = request.widgetPlacement === "belowEditor" ? "belowEditor" : "aboveEditor";
        this.widgets.set(request.widgetKey, { key: request.widgetKey, lines, placement });
      }
    } else if (request.method === "notify" && this.earlyNotices && this.earlyNotices.length < MAX_EARLY_NOTICES) {
      this.earlyNotices.push(request);
    }
  }

  /** The requests that bring a joining page up to date; notices from before any page, once. */
  replay(): UiRequest[] {
    const replay: UiRequest[] = [];
    for (const [statusKey, statusText] of this.statuses) {
      replay.push({ type: "extension_ui_request", id: `status:${statusKey}`, method: "setStatus", statusKey, statusText });
    }
    for (const { key, lines, placement } of this.widgets.values()) {
      replay.push({ type: "extension_ui_request", id: `widget:${key}`, method: "setWidget", widgetKey: key, widgetLines: lines, widgetPlacement: placement });
    }
    replay.push(...(this.earlyNotices ?? []));
    this.earlyNotices = undefined;
    return replay;
  }

  /** The fields Pi Web's state carried; the page reads them after each run. */
  state(): { extensionStatuses: { key: string; text: string }[]; extensionWidgets: ExtensionWidget[] } {
    return {
      extensionStatuses: [...this.statuses].map(([key, text]) => ({ key, text })),
      extensionWidgets: [...this.widgets.values()],
    };
  }
}
