import {
  defaultConfig,
  type Attempt,
  type Catalog,
  type Config,
  type Event,
  type ManifestTask,
  type StatusEvent,
  type Usage,
  type UsageEvent,
} from "@prddd/contract";
import { Array, DateTime, Option, Record, Struct } from "effect";
import { EventOrder } from "./event-order.ts";
import { priceOf } from "./catalog.ts";

const emptyUsage: Usage = {
  input: null,
  cachedInput: null,
  cacheWrite: null,
  output: null,
  reasoning: null,
};
type CostFields = Pick<Attempt, "cost" | "costSource">;

export const costOf = (
  reported: number | null | undefined,
  route: Attempt["route"],
  usage: Usage,
  model: string,
  at: DateTime.Utc,
  catalog: Catalog,
): CostFields => {
  if (route !== "subscription" && reported !== undefined && reported !== null)
    return { cost: reported, costSource: "reported" };
  const unknown: CostFields = { cost: null, costSource: "unknown" };
  if (route === "subscription" || usage.input === null || usage.output === null) return unknown;
  const rate = Array.findFirst(
    catalog.models,
    (entry) => entry.name === model || entry.id === model,
  ).pipe(Option.flatMap((entry) => priceOf(entry, at)));
  if (Option.isNone(rate)) return unknown;
  const price = rate.value;
  const rates =
    price.longContext !== undefined && usage.input > price.longContext.above
      ? price.longContext
      : price;
  const cached = usage.cachedInput ?? 0;
  if (
    cached > usage.input ||
    (usage.cacheWrite !== null && usage.cacheWrite > 0 && price.cacheWritePerMTok === undefined)
  )
    return unknown;
  const micros = Math.round(
    (usage.input - cached) * rates.inputPerMTok +
      cached * rates.cachedInputPerMTok +
      usage.output * rates.outputPerMTok +
      (usage.cacheWrite ?? 0) * (price.cacheWritePerMTok ?? 0),
  );
  return { cost: micros / 1_000_000, costSource: "priced" };
};

export const activityCostOf = (activity: Attempt | UsageEvent, catalog: Catalog) =>
  activity.kind === "usage"
    ? costOf(activity.cost, activity.route, activity.usage, activity.model, activity.ts, catalog)
        .cost
    : activity.cost;

/** Count cost-bearing activities without turning an unknown charge into a known zero. */
export const taskCostOf = (
  task: {
    readonly attempts: ReadonlyArray<Attempt>;
    readonly usageEvents: ReadonlyArray<UsageEvent>;
  },
  catalog: Catalog = defaultConfig.routing.catalog,
) =>
  Array.reduce(
    Array.map(Array.appendAll(task.attempts, task.usageEvents), (activity) =>
      activityCostOf(activity, catalog),
    ),
    { cost: 0, unknown: 0 },
    (total, cost) =>
      cost === null
        ? { ...total, unknown: total.unknown + 1 }
        : { ...total, cost: total.cost + cost },
  );

/** Derive one task's chronological attempts and preserve the first terminal failure as the cutoff. */
export const attemptsFor = (
  events: ReadonlyArray<Event>,
  catalog: Catalog,
  limits: Config["attempts"],
  task?: Pick<ManifestTask, "id" | "model" | "reasoning">,
  gated = false,
) => {
  const attempts: Array<Attempt> = [];
  const usageEvents: Array<UsageEvent> = [];
  const accepted: Array<StatusEvent> = [];
  const pastLimit: Array<StatusEvent> = [];
  let terminal = false;
  let open: Attempt | undefined;
  // The task machine accepts `start` only from `pending` and `failed`, so only those open an attempt.
  let startable = true;
  // `landed` is final: the machine ignores every event after it, so none closes or opens an attempt.
  let landed = false;
  const reachedLimit = (attempt: Attempt) => {
    if (attempt.outcome !== "failed") return false;
    const specified = limits.tasks[attempt.task];
    const maxCost = specified?.maxCostUsd ?? limits.maxCostUsd;
    const failures = Array.reduce(attempts, 0, (count, item) =>
      item.outcome === "failed" ? count + 1 : count,
    );
    return (
      failures >= (specified?.maxAttempts ?? limits.maxAttempts) ||
      (maxCost !== undefined && taskCostOf({ attempts, usageEvents }, catalog).cost >= maxCost)
    );
  };
  const update = (event: StatusEvent) => {
    if (open === undefined) return;
    const closing =
      event.status === "failed" ||
      event.status === "done" ||
      (gated && event.status === "blocked_on_human");
    if (!closing) return;
    const usage = event.usage ?? open.usage;
    const route = event.route ?? open.route;
    const reported =
      event.cost !== undefined
        ? event.cost
        : open.costSource === "reported"
          ? open.cost
          : undefined;
    const attempt: Attempt = Struct.assign(open, {
      usage,
      route,
      session: event.session ?? open.session,
      harness: event.harness ?? open.harness,
      ...costOf(reported, route, usage, open.model, open.startedAt, catalog),
      endedAt: event.ts,
      outcome: event.status === "failed" ? ("failed" as const) : ("verified" as const),
      failure: event.status === "failed" ? (event.failure ?? null) : null,
    });
    attempts[attempts.length - 1] = attempt;
    open = undefined;
    startable = attempt.outcome === "failed";
    terminal = reachedLimit(attempt);
  };
  // loop: closing an attempt or reaching a terminal limit changes how later events are interpreted.
  for (const event of Array.sort(events, EventOrder)) {
    if (event.kind === "usage") {
      usageEvents.push(event);
      terminal = terminal || Option.exists(Array.last(attempts), reachedLimit);
      continue;
    }
    if (terminal) {
      if (event.status === "running") pastLimit.push(event);
      continue;
    }
    accepted.push(event);
    if (landed) continue;
    if (event.status !== "running") {
      update(event);
      landed = event.status === "landed";
      continue;
    }
    if (!startable) continue;
    startable = false;
    const previous = Array.last(attempts);
    const model = event.model ?? task?.model ?? "unknown";
    const reasoning = event.reasoning ?? task?.reasoning ?? "medium";
    const kind =
      event.attempt ??
      Option.match(previous, {
        onNone: () => "first" as const,
        onSome: (last) =>
          last.model === model && last.reasoning === reasoning
            ? ("retry" as const)
            : ("escalation" as const),
      });
    const usage = event.usage ?? emptyUsage;
    const route = event.route ?? null;
    open = {
      task: event.taskId,
      n: attempts.length + 1,
      session: event.session ?? null,
      kind,
      model,
      reasoning,
      harness: event.harness ?? null,
      startedAt: event.ts,
      endedAt: null,
      usage,
      route,
      ...costOf(event.cost, route, usage, model, event.ts, catalog),
      outcome: "open",
      failure: null,
    };
    attempts.push(open);
  }
  return { attempts, usageEvents, accepted, pastLimit, terminal };
};

export const attemptsOf = (
  events: ReadonlyArray<Event>,
  catalog: Catalog = defaultConfig.routing.catalog,
  config: Config = defaultConfig,
) =>
  Record.map(
    Array.groupBy(events, (event): string => event.taskId),
    (group) => attemptsFor(group, catalog, config.attempts, undefined, true).attempts,
  );
