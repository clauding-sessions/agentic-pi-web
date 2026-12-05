// The one-line summaries of a model's Test and catalog fill in Settings › Models (components/models/ModelDetail.tsx).

import type { Translate } from "@/lib/i18n/types";
import type { ModelCatalogState, ModelTestState } from "./view-state";

/** What the last Test found, or null before one. */
export function modelTestSummary(testState: ModelTestState, t: Translate): string | null {
  if (testState.phase === "idle") return null;
  if (testState.phase === "testing") return t("i18n.testingModel");
  const meta = [
    testState.latencyMs !== undefined ? `${testState.latencyMs}ms` : null,
    testState.status !== undefined ? `HTTP ${testState.status}` : null,
  ].filter(Boolean);
  if (testState.phase === "success") {
    return [t("i18n.connected"), ...meta, testState.responseText || null].filter(Boolean).join(" · ");
  }
  return [t("i18n.failed"), ...meta, testState.message].filter(Boolean).join(" · ");
}

/** What the last catalog fill applied and how far its price can be trusted, in the color that says so. */
export function modelCatalogStatus(
  catalogState: ModelCatalogState,
  providerName: string,
  t: Translate,
): { text: string | null; color: string } {
  const color = catalogState.phase === "error"
    ? "var(--danger)"
    : catalogState.phase === "success" && catalogState.recommendation.price.status === "unreliable"
      ? "var(--warning)"
      : "var(--text-dim)";
  if (catalogState.phase === "error") return { text: catalogState.message, color };
  if (catalogState.phase !== "success") return { text: null, color };
  const { recommendation, appliedCount } = catalogState;
  const applied = appliedCount > 0
    ? t("models.catalogFilled", { count: appliedCount })
    : t("models.catalogNoEmptyFields");
  if (recommendation.price.status === "unreliable") {
    const price = recommendation.price.reason === "no-exact-match"
      ? t("models.catalogNoExactMatch")
      : t("models.catalogPriceUnreliable");
    return { text: `${applied} · ${price}`, color };
  }
  const price = recommendation.price.method === "provider"
    ? t("models.catalogPriceProvider", { provider: recommendation.price.providerName ?? recommendation.price.providerId ?? providerName })
    : recommendation.price.method === "base-url"
      ? t("models.catalogPriceBaseUrl", { provider: recommendation.price.providerName ?? recommendation.price.providerId ?? providerName })
      : t("models.catalogPriceConsensus", {
          support: recommendation.price.support,
          total: recommendation.price.total,
        });
  return { text: `${applied} · ${price}`, color };
}
