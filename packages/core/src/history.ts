import type { Config, Judgment, Reasoning } from "@prddd/contract";
import { Array, DateTime, Option, Order, Result, Struct } from "effect";
import { costOf } from "./attempts.ts";
import { eligibleOf } from "./catalog.ts";
import { metricsOf, type MetricTask } from "./metrics.ts";

interface Candidate {
  readonly model: string;
  readonly modelId: string;
  readonly reasoning: Reasoning;
  readonly harness: string;
  readonly subscription: boolean;
}
type Ranked = Candidate & NonNullable<Judgment["history"]>["candidates"][number];

export const historyCandidates = (routing: Config["routing"]): ReadonlyArray<Candidate> =>
  Array.flatMap(eligibleOf(routing.catalog, routing.access, routing.harnesses), (model) =>
    Array.flatMap(
      Array.filter(model.harnesses, (name: string) =>
        Array.contains(routing.harnesses ?? [], name),
      ),
      (harness: string) =>
        Array.map(model.reasoning, (reasoning) => ({
          model: model.name,
          modelId: model.id,
          harness,
          reasoning,
          subscription: Array.isReadonlyArrayNonEmpty(
            eligibleOf(
              { ...routing.catalog, models: [model] },
              Array.filter(routing.access ?? [], (grant) => grant.route === "subscription"),
              [harness],
            ),
          ),
        })),
    ),
  );

/** Rank concrete model versions on finished work, attributing retries to the first choice. */
export const rankOf = (
  category: string,
  candidates: ReadonlyArray<Candidate>,
  outcomes: ReadonlyArray<MetricTask>,
  routing: Config["routing"],
): ReadonlyArray<Ranked> => {
  const ranked = Array.filterMap(candidates, (candidate) => {
    const finished = Array.filterMap(outcomes, (task) => {
      if (
        category !== (task.category ?? "uncategorised") ||
        !Array.isReadonlyArrayNonEmpty(task.attempts)
      )
        return Result.failVoid;
      const first = Array.headNonEmpty(task.attempts);
      const last = Array.lastNonEmpty(task.attempts);
      if (
        (!task.terminal && last.outcome !== "verified") ||
        first.modelId !== candidate.modelId ||
        first.reasoning !== candidate.reasoning ||
        first.harness?.name !== candidate.harness
      )
        return Result.failVoid;
      return Result.succeed({
        task,
        ended: DateTime.toEpochMillis(task.completedAt ?? last.endedAt ?? first.startedAt),
      });
    });
    const window = Array.take(
      Array.sortWith(finished, Struct.get("ended"), Order.flip(Order.Number)),
      routing.window,
    );
    if (Array.length(window) < routing.minTasks) return Result.failVoid;
    const group = Option.getOrUndefined(
      Array.head(metricsOf(Array.map(window, Struct.get("task")), [], routing.catalog)),
    );
    if (group === undefined) return Result.failVoid;
    const { tasks, costPerVerified, firstPassRate, leftOut, medianHoursToDone } = group.metrics;
    const comparisonCost =
      candidate.subscription && routing.prefer.subscriptionsFirst
        ? Option.getOrNull(
            Array.head(
              metricsOf(
                Array.map(window, ({ task }) => ({
                  ...task,
                  attempts: Array.map(task.attempts, (a) =>
                    a.route !== "subscription"
                      ? a
                      : {
                          ...a,
                          ...costOf(null, "api", a.usage, a.model, a.startedAt, routing.catalog),
                        },
                  ),
                  usageEvents: Array.map(task.usageEvents, (e) =>
                    e.route !== "subscription" ? e : { ...e, cost: null, route: "api" as const },
                  ),
                })),
                [],
                routing.catalog,
              ),
            ).pipe(Option.map((g) => g.metrics.costPerVerified)),
          )
        : costPerVerified;
    if (
      firstPassRate < routing.thresholds.firstPass ||
      (routing.thresholds.hours !== undefined &&
        medianHoursToDone !== null &&
        medianHoursToDone > routing.thresholds.hours) ||
      (routing.prefer.ceilingUsd !== undefined &&
        comparisonCost !== null &&
        comparisonCost > routing.prefer.ceilingUsd)
    )
      return Result.failVoid;
    return Result.succeed({
      ...candidate,
      tasks,
      costPerVerified: comparisonCost,
      firstPass: firstPassRate,
      leftOut: leftOut.tasks,
    });
  });
  return Array.sort(
    ranked,
    Order.combineAll([
      Order.mapInput(
        Order.flip(Order.Boolean),
        (x: Ranked) => routing.prefer.subscriptionsFirst && x.subscription,
      ),
      Order.mapInput(Order.Number, (x: Ranked) => x.costPerVerified ?? Infinity),
      Order.mapInput(Order.flip(Order.Number), (x: Ranked) => x.firstPass),
    ]),
  );
};

export const historyChoice = (
  ranked: ReadonlyArray<Ranked>,
  gated: boolean,
  sample: number,
  explore: number,
) => {
  const explored = !gated && sample < explore && Array.length(ranked) > 1;
  return Option.map(Array.get(ranked, explored ? 1 : 0), (choice) => ({ choice, explored }));
};
