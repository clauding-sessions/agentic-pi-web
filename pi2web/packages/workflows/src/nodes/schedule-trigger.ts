// Schedule Trigger (07-triggers.md §3): croner in the workflow's time zone, one
// scheduler timer for all rules, next_due_at per rule in trigger_state, missed runs per
// settings.missedRuns (skip · runOnce · runAll), never older than 7 days.

import { Cron } from "croner";
import { DateTime } from "luxon";
import { WorkflowError } from "../errors.ts";
import type { NodeType } from "../node-types.ts";
import type { TriggerContext } from "../trigger-node-types.ts";
import type { Item, ParameterValue } from "../types.ts";

const MISSED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** A wake later than this counts as missed (system sleep, clock jump, restart). */
const LATE_TOLERANCE_MS = 60_000;
const MAX_MISSED_SCAN = 10_000;

export type ScheduleInterval = "seconds" | "minutes" | "hours" | "days" | "weeks" | "months" | "cron";

export interface ScheduleRule {
  interval: ScheduleInterval;
  secondsInterval?: number;
  minutesInterval?: number;
  hoursInterval?: number;
  daysInterval?: number;
  weeksInterval?: number;
  monthsInterval?: number;
  triggerAtHour?: number;
  triggerAtMinute?: number;
  triggerAtDay?: ParameterValue;
  triggerAtDayOfMonth?: number;
  expression?: string;
  skipIfRunning?: boolean;
}

function int(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(Math.max(Math.floor(number), min), max);
}

const WEEKDAYS: Record<string, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

/** The croner pattern of a rule (6 fields, with seconds). */
export function rulePattern(rule: ScheduleRule): string {
  const minute = int(rule.triggerAtMinute, 0, 0, 59);
  const hour = int(rule.triggerAtHour, 0, 0, 23);
  switch (rule.interval) {
    case "seconds": {
      const seconds = int(rule.secondsInterval, 30, 10, 59);
      return `*/${seconds} * * * * *`;
    }
    case "minutes": return `0 */${int(rule.minutesInterval, 5, 1, 59)} * * * *`;
    case "hours": return `0 ${minute} */${int(rule.hoursInterval, 1, 1, 23)} * * *`;
    case "days": {
      const days = int(rule.daysInterval, 1, 1, 31);
      return `0 ${minute} ${hour} ${days === 1 ? "*" : `*/${days}`} * *`;
    }
    case "weeks": {
      const raw = Array.isArray(rule.triggerAtDay) ? rule.triggerAtDay : rule.triggerAtDay === undefined || rule.triggerAtDay === null ? [] : [rule.triggerAtDay];
      const days = [...new Set(raw.map((day) => (typeof day === "number" ? day : WEEKDAYS[String(day).toLowerCase()])).filter((day): day is number => day !== undefined && Number.isInteger(day) && day >= 0 && day <= 6))].sort();
      return `0 ${minute} ${hour} * * ${days.length ? days.join(",") : "1"}`;
    }
    case "months": {
      const day = int(rule.triggerAtDayOfMonth, 1, 1, 31);
      const months = int(rule.monthsInterval, 1, 1, 12);
      return `0 ${minute} ${hour} ${day === 31 ? "L" : day} ${months === 1 ? "*" : `*/${months}`} *`;
    }
    case "cron": {
      const expression = String(rule.expression ?? "").trim();
      if (!expression) throw new WorkflowError("invalid_parameter", "The cron expression is empty");
      const fields = expression.split(/\s+/);
      if (fields.length !== 5 && fields.length !== 6) throw new WorkflowError("invalid_parameter", `"${expression}" needs 5 or 6 fields`);
      return fields.length === 5 ? `0 ${expression}` : expression;
    }
    default:
      throw new WorkflowError("invalid_parameter", `Unknown interval "${String(rule.interval)}"`);
  }
}

export function ruleCron(rule: ScheduleRule, timezone: string): Cron {
  const pattern = rulePattern(rule);
  try {
    return new Cron(pattern, { timezone, paused: true });
  } catch (error) {
    throw new WorkflowError("invalid_parameter", `Invalid schedule "${pattern}": ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Every-N-weeks: only weeks whose index since the epoch is a multiple of N. */
function weekMatches(rule: ScheduleRule, at: Date, timezone: string): boolean {
  if (rule.interval !== "weeks") return true;
  const weeks = int(rule.weeksInterval, 1, 1, 52);
  if (weeks === 1) return true;
  const start = DateTime.fromJSDate(at, { zone: timezone }).startOf("week");
  return Math.floor(start.toMillis() / (7 * 24 * 60 * 60 * 1000)) % weeks === 0;
}

export function nextRun(rule: ScheduleRule, cron: Cron, after: Date, timezone: string): Date | null {
  let cursor = after;
  for (let guard = 0; guard < 400; guard += 1) {
    const next = cron.nextRun(cursor);
    if (!next) return null;
    if (weekMatches(rule, next, timezone)) return next;
    cursor = next;
  }
  return null;
}

/** The n8n-compatible output item of a run due at `at`. */
export function scheduleItem(at: Date, timezone: string): Item {
  const local = DateTime.fromJSDate(at, { zone: timezone });
  return {
    json: {
      timestamp: local.toISO(),
      "Readable date": local.toFormat("MMMM d yyyy, h:mm:ss a"),
      "Readable time": local.toFormat("h:mm:ss a"),
      "Day of week": local.toFormat("cccc"),
      Year: local.toFormat("yyyy"),
      Month: local.toFormat("LLLL"),
      "Day of month": local.toFormat("dd"),
      Hour: local.toFormat("HH"),
      Minute: local.toFormat("mm"),
      Second: local.toFormat("ss"),
      Timezone: `${timezone} (UTC${local.toFormat("ZZ")})`,
    },
  };
}

export interface MissedPlan {
  /** Due times to run now, oldest first. */
  runs: Date[];
  missed: number;
}

/** Due times between `from` (inclusive) and `now`, within 7 days, per policy (07 §3). */
export function planMissed(
  rule: ScheduleRule,
  cron: Cron,
  from: Date,
  now: Date,
  timezone: string,
  policy: "skip" | "runOnce" | "runAll",
  max: number,
): MissedPlan {
  const oldest = now.getTime() - MISSED_MAX_AGE_MS;
  const due: Date[] = [];
  let cursor: Date | null = from;
  let total = 0;
  while (cursor && cursor.getTime() <= now.getTime() && total < MAX_MISSED_SCAN) {
    if (cursor.getTime() >= oldest) {
      total += 1;
      if (due.length < Math.max(max, 1)) due.push(cursor);
    }
    cursor = nextRun(rule, cron, cursor, timezone);
  }
  if (policy === "skip" || total === 0) return { runs: [], missed: total };
  if (policy === "runOnce") return { runs: due.slice(0, 1), missed: total };
  return { runs: due.slice(0, max), missed: total };
}

interface RuleCursor {
  pattern: string;
  timezone: string;
  nextDueAt: string;
}

function readRules(ctx: Pick<TriggerContext, "getNodeParameter">): ScheduleRule[] {
  const raw = ctx.getNodeParameter<{ rule?: ScheduleRule[] } | ScheduleRule[]>("rules", { rule: [] });
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.rule) ? raw.rule : [];
  if (list.length === 0) throw new WorkflowError("invalid_parameter", "The schedule needs at least one rule");
  return list;
}

export const scheduleTrigger: NodeType = {
  apiVersion: 1,
  name: "scheduleTrigger",
  displayName: "Schedule Trigger",
  description: "Runs the workflow on a schedule",
  icon: "builtin:clock",
  group: ["trigger"],
  aliases: ["cron", "interval", "timer", "every"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "rules",
      displayName: "Trigger rules",
      type: "fixedCollection",
      typeOptions: { multipleValues: true },
      default: { rule: [{ interval: "days", triggerAtHour: 9, triggerAtMinute: 0 }] },
      options: [
        {
          name: "rule",
          displayName: "Rule",
          type: "collection",
          default: {},
          options: [
            {
              name: "interval",
              displayName: "Interval",
              type: "options",
              default: "days",
              options: [
                { name: "Seconds", value: "seconds" },
                { name: "Minutes", value: "minutes" },
                { name: "Hours", value: "hours" },
                { name: "Days", value: "days" },
                { name: "Weeks", value: "weeks" },
                { name: "Months", value: "months" },
                { name: "Cron expression", value: "cron" },
              ],
            },
            { name: "secondsInterval", displayName: "Seconds between runs", type: "number", default: 30, typeOptions: { minValue: 10, maxValue: 59 }, displayOptions: { show: { interval: ["seconds"] } } },
            { name: "minutesInterval", displayName: "Minutes between runs", type: "number", default: 5, typeOptions: { minValue: 1, maxValue: 59 }, displayOptions: { show: { interval: ["minutes"] } } },
            { name: "hoursInterval", displayName: "Hours between runs", type: "number", default: 1, typeOptions: { minValue: 1, maxValue: 23 }, displayOptions: { show: { interval: ["hours"] } } },
            { name: "daysInterval", displayName: "Days between runs", type: "number", default: 1, typeOptions: { minValue: 1, maxValue: 31 }, displayOptions: { show: { interval: ["days"] } } },
            { name: "weeksInterval", displayName: "Weeks between runs", type: "number", default: 1, typeOptions: { minValue: 1, maxValue: 52 }, displayOptions: { show: { interval: ["weeks"] } } },
            { name: "monthsInterval", displayName: "Months between runs", type: "number", default: 1, typeOptions: { minValue: 1, maxValue: 12 }, displayOptions: { show: { interval: ["months"] } } },
            {
              name: "triggerAtDay",
              displayName: "Weekdays",
              type: "multiOptions",
              default: [1],
              options: [
                { name: "Monday", value: 1 },
                { name: "Tuesday", value: 2 },
                { name: "Wednesday", value: 3 },
                { name: "Thursday", value: 4 },
                { name: "Friday", value: 5 },
                { name: "Saturday", value: 6 },
                { name: "Sunday", value: 0 },
              ],
              displayOptions: { show: { interval: ["weeks"] } },
            },
            { name: "triggerAtDayOfMonth", displayName: "Day of month (31 = last)", type: "number", default: 1, typeOptions: { minValue: 1, maxValue: 31 }, displayOptions: { show: { interval: ["months"] } } },
            { name: "triggerAtHour", displayName: "Hour", type: "number", default: 9, typeOptions: { minValue: 0, maxValue: 23 }, displayOptions: { show: { interval: ["days", "weeks", "months"] } } },
            { name: "triggerAtMinute", displayName: "Minute", type: "number", default: 0, typeOptions: { minValue: 0, maxValue: 59 }, displayOptions: { show: { interval: ["hours", "days", "weeks", "months"] } } },
            { name: "expression", displayName: "Cron expression", type: "string", default: "0 9 * * 1-5", placeholder: "0 9 * * 1-5", hint: "5 fields, or 6 with seconds first", displayOptions: { show: { interval: ["cron"] } } },
            { name: "skipIfRunning", displayName: "Skip while a run is active", type: "boolean", default: false },
          ],
        },
      ],
    },
  ],
  trigger: {
    async manualTrigger(ctx) {
      return [scheduleItem(new Date(), ctx.workflow.timezone)];
    },
    async activate(ctx) {
      const timezone = ctx.workflow.timezone;
      const rules = readRules(ctx);
      const crons = rules.map((rule) => ruleCron(rule, timezone));
      const missedPolicy = ctx.settings.missedRuns ?? "runOnce";
      const missedMax = Math.min(Math.max(ctx.settings.missedRunsMax ?? 10, 1), 1000);
      const stored = (ctx.getState().cursor as { rules?: RuleCursor[] } | undefined)?.rules ?? [];
      const next: (Date | null)[] = [];
      let active = true;

      const ruleAt = (index: number): ScheduleRule => {
        const rule = rules[index];
        if (!rule) throw new WorkflowError("invalid_parameter", `Schedule rule ${index + 1} does not exist`);
        return rule;
      };
      const cronAt = (index: number) => {
        const cron = crons[index];
        if (!cron) throw new WorkflowError("invalid_parameter", `Schedule rule ${index + 1} does not exist`);
        return cron;
      };

      const save = () => {
        const cursors: RuleCursor[] = rules.map((rule, index) => ({ pattern: rulePattern(rule), timezone, nextDueAt: next[index]?.toISOString() ?? "" }));
        const earliest = next.filter((date): date is Date => Boolean(date)).sort((left, right) => left.getTime() - right.getTime())[0];
        ctx.setState({ cursor: { rules: cursors }, ...(earliest ? { nextDueAt: earliest.toISOString() } : { nextDueAt: undefined }) });
      };

      const fire = async (index: number, at: Date, customData?: Record<string, string>) => {
        if (ruleAt(index).skipIfRunning && ctx.isWorkflowRunning()) {
          ctx.logger.info(`skipped the run due ${at.toISOString()}: a run is active`);
          return;
        }
        await ctx.emit([scheduleItem(at, timezone)], {
          dedupeKey: `schedule:${index}:${at.toISOString()}`,
          ...(customData ? { customData } : {}),
        });
      };

      const runPlan = async (index: number, from: Date, now: Date) => {
        const plan = planMissed(ruleAt(index), cronAt(index), from, now, timezone, missedPolicy, missedMax);
        if (plan.missed === 0) return;
        if (plan.runs.length === 0) {
          ctx.logger.info(`skipped ${plan.missed} missed run(s)`);
          return;
        }
        ctx.logger.info(`catching up ${plan.runs.length} of ${plan.missed} missed run(s)`);
        for (const at of plan.runs) {
          await fire(index, at, missedPolicy === "runOnce" ? { missed: String(plan.missed) } : { missed: "1" });
        }
      };

      const arm = (index: number) => {
        const due = next[index];
        if (!due || !active) return;
        ctx.schedule(due, () => {
          if (!active) return;
          const now = new Date();
          const late = now.getTime() - due.getTime() > LATE_TOLERANCE_MS;
          next[index] = nextRun(ruleAt(index), cronAt(index), now, timezone);
          save();
          arm(index);
          if (late) void runPlan(index, due, now);
          else void fire(index, due);
        });
      };

      const now = new Date();
      for (let index = 0; index < rules.length; index += 1) {
        const pattern = rulePattern(ruleAt(index));
        const previous = stored[index];
        const previousDue = previous && previous.pattern === pattern && previous.timezone === timezone && previous.nextDueAt ? new Date(previous.nextDueAt) : null;
        if (previousDue && previousDue.getTime() < now.getTime() - LATE_TOLERANCE_MS) {
          // Missed while Pi2Web was down: catch up per policy once the activation is complete
          // (through the scheduler, so it also stops with the workflow), then continue from now.
          const from = previousDue;
          ctx.schedule(now, () => {
            if (active) void runPlan(index, from, new Date());
          });
          next[index] = nextRun(ruleAt(index), cronAt(index), now, timezone);
        } else {
          next[index] = previousDue && previousDue.getTime() >= now.getTime() - LATE_TOLERANCE_MS ? previousDue : nextRun(ruleAt(index), cronAt(index), now, timezone);
        }
      }
      save();
      for (let index = 0; index < rules.length; index += 1) arm(index);

      return {
        deactivate() {
          active = false;
        },
        nextRunAt() {
          return next.filter((date): date is Date => Boolean(date)).sort((left, right) => left.getTime() - right.getTime())[0]?.toISOString();
        },
      };
    },
  },
};
