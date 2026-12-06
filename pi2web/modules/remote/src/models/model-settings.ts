// Settings › Remote, per device (T12.6, PLAN §7.6): which LLM credentials the
// PC's sessions use, its own logins (from the start) or this orchestrator's
// models, what the orchestrator's models cost for it, and an optional budget
// per calendar month (T11.1/6): once the month's cost reaches it, the
// orchestrator refuses the PC's further model requests until the next month
// (UTC) or a higher budget. Both live beside the device list: `models.json`
// with the choice and the budget, `model-usage.json` with the tokens and cost
// per device and month. The usage counts in memory as a call ends and is
// written a moment later, not on every token.
import { join } from "node:path";
import { readJsonFile, writeJsonFile } from "@pi2web/remote-tls";
import { z } from "zod";

export const MODEL_MODES = ["own", "orchestrator"] as const;
export type ModelMode = (typeof MODEL_MODES)[number];

const DeviceId = z.string().regex(/^[\w-]{1,64}$/);
/** The highest budget accepted, in the orchestrator's price unit (USD in pi's model list). */
export const MAX_BUDGET = 1_000_000;
export const BudgetSchema = z.number().positive().max(MAX_BUDGET);
const ChoiceSchema = z.strictObject({ mode: z.enum(MODEL_MODES), budget: BudgetSchema.optional() });
const ChoicesSchema = z.strictObject({ version: z.literal(1), devices: z.record(DeviceId, ChoiceSchema) });
type Choice = z.infer<typeof ChoiceSchema>;

const Count = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);
const MonthSchema = z.strictObject({ requests: Count, input: Count, output: Count, cacheRead: Count, cacheWrite: Count, cost: Count });
const Month = z.string().regex(/^\d{4}-\d{2}$/);
const UsageSchema = z.strictObject({ version: z.literal(1), devices: z.record(DeviceId, z.record(Month, MonthSchema)) });

export type MonthUsage = z.infer<typeof MonthSchema>;
export interface UsageView {
  month: MonthUsage;
  total: MonthUsage;
}

const empty = (): MonthUsage => ({ requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
const WRITE_DELAY_MS = 2_000;

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);

export class ModelSettings {
  private readonly choicesFile: string;
  private readonly usageFile: string;
  private usage: z.infer<typeof UsageSchema> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private readonly now: () => Date;

  constructor(dir: string, now: () => Date = () => new Date()) {
    this.choicesFile = join(dir, "models.json");
    this.usageFile = join(dir, "model-usage.json");
    this.now = now;
  }

  /** A device without a choice uses its own logins. A damaged file counts as no choice: the orchestrator lends nothing by mistake. */
  mode(deviceId: string): ModelMode {
    return this.choices().devices[deviceId]?.mode ?? "own";
  }

  setMode(deviceId: string, mode: ModelMode): void {
    this.writeChoice(deviceId, { ...this.choices().devices[deviceId], mode });
  }

  /** The monthly budget, if one is set. */
  budget(deviceId: string): number | undefined {
    return this.choices().devices[deviceId]?.budget;
  }

  /** A budget per calendar month, or none with `null`. It stays when the PC goes back to its own logins. */
  setBudget(deviceId: string, budget: number | null): void {
    const { budget: _old, ...choice } = this.choices().devices[deviceId] ?? { mode: "own" as const };
    this.writeChoice(deviceId, budget === null ? choice : { ...choice, budget: BudgetSchema.parse(budget) });
  }

  /** The budget when this month's cost has reached it; undefined while the PC may still call. */
  budgetReached(deviceId: string): number | undefined {
    const budget = this.budget(deviceId);
    return budget !== undefined && this.view(deviceId).month.cost >= budget ? budget : undefined;
  }

  /** A revoked device's choice and budget go; its usage stays for the record. */
  forget(deviceId: string): void {
    this.writeChoice(deviceId, { mode: "own" });
  }

  /** One finished call of `deviceId`: the usage pi-ai reported with the final message. */
  record(deviceId: string, usage: unknown): void {
    const data = this.loadUsage();
    const month = this.now().toISOString().slice(0, 7);
    const months = (data.devices[deviceId] ??= {});
    const entry = (months[month] ??= empty());
    const u = (usage ?? {}) as { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; cost?: { total?: unknown } };
    entry.requests += 1;
    entry.input += num(u.input);
    entry.output += num(u.output);
    entry.cacheRead += num(u.cacheRead);
    entry.cacheWrite += num(u.cacheWrite);
    entry.cost += num(u.cost?.total);
    this.timer ??= setTimeout(() => this.flush(), WRITE_DELAY_MS).unref();
  }

  view(deviceId: string): UsageView {
    const months = this.loadUsage().devices[deviceId] ?? {};
    const total = empty();
    for (const entry of Object.values(months)) for (const key of Object.keys(total) as (keyof MonthUsage)[]) total[key] += entry[key];
    return { month: months[this.now().toISOString().slice(0, 7)] ?? empty(), total };
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.usage) writeJsonFile(this.usageFile, this.usage);
  }

  /** A device on its own logins without a budget has no entry. */
  private writeChoice(deviceId: string, choice: Choice): void {
    const others = Object.fromEntries(Object.entries(this.choices().devices).filter(([id]) => id !== deviceId));
    const kept = choice.mode !== "own" || choice.budget !== undefined;
    writeJsonFile(this.choicesFile, { version: 1, devices: kept ? { ...others, [deviceId]: choice } : others });
  }

  private choices(): z.infer<typeof ChoicesSchema> {
    try {
      return readJsonFile(this.choicesFile, ChoicesSchema) ?? { version: 1, devices: {} };
    } catch {
      return { version: 1, devices: {} };
    }
  }

  private loadUsage(): z.infer<typeof UsageSchema> {
    if (!this.usage) {
      try {
        this.usage = readJsonFile(this.usageFile, UsageSchema) ?? { version: 1, devices: {} };
      } catch {
        this.usage = { version: 1, devices: {} };
      }
    }
    return this.usage;
  }
}
