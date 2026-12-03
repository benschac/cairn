import {
  type AccountAllowance,
  type AllowanceShare,
  type Allocation,
  type Catalog,
  type ModelUsage,
  type SessionUsage,
  type Subscription,
  type TaskUsage,
  type TraceTask,
  type UsageEstimate,
  defaultConfig,
  Reasoning,
  SessionId,
} from "@prddd/contract";
import { Array, BigDecimal, DateTime, Number, Option, Record, Schema, String } from "effect";

import { allocationOf, allowanceOf } from "./allowance.ts";
import type { AllowanceSnapshot, BillingPeriod, FeeSession } from "./allowance.ts";
import { estimateOf } from "./estimate.ts";
import type { CallUsage } from "./estimate.ts";
import { taskUsageOf, treesOf } from "./usage.ts";
import type {
  Allocation as SessionAllocation,
  SessionTree,
  UsageCall,
  UsageSession,
} from "./usage.ts";

/** The `Some` results of `f` over `items`. */
const choose = <A, B>(
  items: ReadonlyArray<A>,
  f: (item: A) => Option.Option<B>,
): ReadonlyArray<B> => Array.getSomes(Array.map(items, f));

/** A stored session as the trace sees it: what `taskUsageOf` reads, and when it ran. */
export interface TimedSession extends UsageSession {
  readonly agent: string | null;
  readonly startedAt: DateTime.Utc | null;
  readonly endedAt: DateTime.Utc | null;
}

/**
 * What the trace's usage is built from, all read from `cairn.db` and the config: every session,
 * call, allocation and allowance snapshot, the catalog that prices calls, the subscriptions and the
 * time that decides whether a billing period is still open.
 */
export interface UsageInput {
  readonly allocations: ReadonlyArray<SessionAllocation>;
  readonly calls: ReadonlyArray<UsageCall>;
  readonly catalog: Catalog;
  readonly now: DateTime.Utc;
  readonly sessions: ReadonlyArray<TimedSession>;
  readonly snapshots: ReadonlyArray<AllowanceSnapshot>;
  readonly subscriptions: ReadonlyArray<Subscription>;
}

/** No stored usage: a trace built without `cairn.db` still has each task's billed cost. */
const noInput: UsageInput = {
  allocations: [],
  calls: [],
  catalog: defaultConfig.routing.catalog,
  now: DateTime.makeUnsafe(0),
  sessions: [],
  snapshots: [],
  subscriptions: [],
};

const unknownEstimate: UsageEstimate = {
  assumptions: [],
  coverage: { calls: 0, priced: 0 },
  excluded: [],
  sources: [],
  usd: null,
};

const MICRO = 6;

const microDollars = (usd: number, share = 1) =>
  BigDecimal.multiply(BigDecimal.fromNumberUnsafe(usd), BigDecimal.fromNumberUnsafe(share));

/** Dollars summed and rounded once, to the micro-dollar, so a sum does not depend on float error. */
const sumUsd = (parts: ReadonlyArray<BigDecimal.BigDecimal>) =>
  BigDecimal.toNumberUnsafe(
    BigDecimal.round(BigDecimal.sumAll(parts), { mode: "half-even", scale: MICRO }),
  );

const count = (tokens: number | null) => Option.getOrElse(Option.fromNullOr(tokens), () => 0);

/** The calls that report every count a price needs; the others are counted and left unpriced. */
const priceable = (call: UsageCall): Option.Option<CallUsage> =>
  Option.all({
    cachedInput: Option.fromNullOr(call.cachedInput),
    input: Option.fromNullOr(call.input),
    output: Option.fromNullOr(call.output),
  }).pipe(Option.map((counts) => ({ ...counts, at: call.at, model: call.model })));

/** The API-equivalent estimate of calls. A call with a missing count is in `coverage.calls` and never priced. */
const estimateOfCalls = (calls: ReadonlyArray<UsageCall>, catalog: Catalog): UsageEstimate => {
  const complete = Array.getSomes(Array.map(calls, priceable));
  const estimate = estimateOf(complete, catalog);
  return {
    ...estimate,
    assumptions:
      Array.length(complete) < Array.length(calls)
        ? Array.append(estimate.assumptions, "Calls with unreported token counts are not priced.")
        : estimate.assumptions,
    coverage: { calls: Array.length(calls), priced: estimate.coverage.priced },
  };
};

/** The estimate's dollars when every call was priced; unknown when any was not. */
const wholeUsdOf = ({ coverage, usd }: UsageEstimate) =>
  coverage.priced === coverage.calls ? usd : null;

/** The sum over sessions of share × estimate; the other lists are the union of the sessions'. */
const apiEstimateOf = (sessions: ReadonlyArray<SessionUsage>): UsageEstimate => {
  const priced = choose(sessions, ({ estimate, share }) =>
    Option.map(Option.fromNullOr(estimate.usd), (usd) => microDollars(usd, share)),
  );
  const union = <A>(pick: (session: SessionUsage) => ReadonlyArray<A>) =>
    Array.dedupe(Array.flatMap(sessions, pick));
  return {
    assumptions: union(({ estimate }) => estimate.assumptions),
    coverage: {
      calls: Number.sumAll(Array.map(sessions, ({ estimate }) => estimate.coverage.calls)),
      priced: Number.sumAll(Array.map(sessions, ({ estimate }) => estimate.coverage.priced)),
    },
    excluded: union(({ estimate }) => estimate.excluded),
    sources: union(({ estimate }) => estimate.sources),
    usd: Array.isReadonlyArrayNonEmpty(priced) ? sumUsd(priced) : null,
  };
};

const decodeReasoning = Schema.decodeUnknownOption(Reasoning);

/** What each model did in a session, with the reasoning it ran at, in the order its calls came. */
const byModelOf = (calls: ReadonlyArray<UsageCall>): ReadonlyArray<ModelUsage> =>
  Array.map(
    Record.values(Array.groupBy(calls, (call) => `${call.model ?? ""}\n${call.reasoning ?? ""}`)),
    (group): ModelUsage => {
      const first = Array.headNonEmpty(group);
      const sum = (tokens: (call: UsageCall) => number | null) =>
        Number.sumAll(Array.map(group, (call) => count(tokens(call))));
      return {
        cacheWrite: null,
        cachedInput: sum((call) => call.cachedInput),
        input: sum((call) => call.input),
        model: Option.getOrElse(Option.fromNullOr(first.model), () => "unknown"),
        output: sum((call) => call.output),
        reasoning: Option.getOrNull(
          Option.flatMap(Option.fromNullOr(first.reasoning), decodeReasoning),
        ),
        reasoningTokens: Array.some(group, (call) => call.reasoningTokens !== null)
          ? sum((call) => call.reasoningTokens)
          : null,
      };
    },
  );

/** Costs the providers reported or the catalog priced, with the session each belongs to. */
interface Billed {
  readonly session: string | null;
  readonly subscription: boolean;
  readonly cost: number | null;
}

const billedUsd = (costs: ReadonlyArray<Billed>): number | null => {
  const known = choose(costs, ({ cost }) =>
    Option.map(Option.fromNullOr(cost), (usd) => microDollars(usd)),
  );
  return Array.isReadonlyArrayNonEmpty(known) ? sumUsd(known) : null;
};

const sessionKind = (root: UsageSession) =>
  Option.getOrElse(Option.fromNullOr(root.purpose), () =>
    root.parentId === null ? ("attempt" as const) : ("subagent" as const),
  );

const decodeSession = Schema.decodeUnknownOption(SessionId);

const periodOf = (
  fee: NonNullable<Subscription["fee"]>,
  at: DateTime.Utc,
  now: DateTime.Utc,
): BillingPeriod => {
  const start = DateTime.startOf(at, fee.period);
  const end = DateTime.add(start, fee.period === "month" ? { months: 1 } : { years: 1 });
  return { end, open: DateTime.isGreaterThan(end, now), start };
};

/** When a chain ran: when it started, or else its first call. */
const atOf = (tree: SessionTree<TimedSession>, calls: ReadonlyArray<UsageCall>) =>
  Option.orElse(Option.fromNullOr(tree.root.startedAt), () =>
    Option.flatMap(
      Array.head(
        Array.sort(
          Array.map(calls, ({ at }) => at),
          String.Order,
        ),
      ),
      DateTime.make,
    ),
  );

/** What the trace shows of usage: each task's, built from the same input. */
export interface TraceUsage {
  readonly account: ReadonlyArray<AccountAllowance>;
  readonly of: (task: Pick<TraceTask, "attempts" | "id" | "usageEvents">) => TaskUsage;
}

/** The sessions of activities that ran over a metered route. */
const meteredOf = (
  activities: ReadonlyArray<{ readonly route: string | null; readonly session: string | null }>,
): ReadonlyArray<string> =>
  choose(activities, ({ route, session }) =>
    route !== null && route !== "subscription" ? Option.fromNullOr(session) : Option.none(),
  );

/** What a grouping by session holds for each of `members`, in order. */
const within = <A>(by: Record<string, ReadonlyArray<A>>, members: ReadonlyArray<string>) =>
  Array.flatMap(members, (id) => Option.getOrElse(Record.get(by, id), (): ReadonlyArray<A> => []));

/** A session chain with everything the trace reads of it, found once. */
interface Chain {
  readonly tree: SessionTree<TimedSession>;
  readonly calls: ReadonlyArray<UsageCall>;
  readonly subscription: Option.Option<Subscription>;
  readonly at: Option.Option<DateTime.Utc>;
}

/** A chain on a subscription with a fee, placed in the billing period its time falls in. */
interface Placement {
  readonly at: DateTime.Utc;
  readonly chain: Chain;
  readonly subscription: Subscription;
  readonly period: BillingPeriod;
  readonly key: string;
}

/**
 * Builds the trace's usage (see `spec.contract.usage-in-the-trace`). A task's sessions come from
 * `taskUsageOf`, so a session its commits name twice counts once; each carries its calls per model,
 * its API-equivalent estimate and the cost its attempts or reviews billed. What it took of an
 * allowance counts only where `allowanceOf` could attribute it, and the fee allocated to it only
 * where `allocationOf` could split the period's fee. Nothing stored gives a task its billed cost
 * and an unknown estimate. What every task shares, the chains, their placement and each period's
 * split, is found once, so the work grows with the sessions and not with tasks times sessions.
 */
export const usageOf = (
  usage: Option.Option<UsageInput>,
  tasks: ReadonlyArray<Pick<TraceTask, "attempts" | "usageEvents">>,
): TraceUsage => {
  const input = Option.getOrElse(usage, () => noInput);
  // A session an attempt or review ran over a metered route is not on a subscription.
  const metered = Record.fromIterableWith(
    Array.flatMap(tasks, ({ attempts, usageEvents }) =>
      Array.appendAll(meteredOf(attempts), meteredOf(usageEvents)),
    ),
    (id) => [id, true as const],
  );
  const callsBySession = Array.groupBy(input.calls, ({ sessionId }) => sessionId);
  const snapshotsBySession = Array.groupBy(input.snapshots, ({ sessionId }) => sessionId);
  const sessionsById = Record.fromIterableBy(input.sessions, ({ id }) => id);
  const allocationsBySession = Array.groupBy(input.allocations, ({ sessionId }) => sessionId);
  const allowance = allowanceOf(
    input.snapshots,
    Array.map(input.sessions, ({ endedAt, id, startedAt }) => ({ endedAt, id, startedAt })),
    input.subscriptions,
  );
  const sharesBySession = Array.groupBy(allowance.shares, ({ session }) => session);

  /** The subscription a chain ran on: the one whose allowance it read, else the only one for its agent's harness. */
  const subscriptionOf = (tree: SessionTree<TimedSession>) => {
    if (Array.some(tree.members, (id) => Record.has(metered, id))) return Option.none();
    const read = within(snapshotsBySession, tree.members);
    return Option.orElse(
      Array.findFirst(input.subscriptions, (subscription) =>
        Array.some(read, ({ allowanceId }) =>
          String.startsWith(`${subscription.id}:`)(allowanceId),
        ),
      ),
      () => {
        const sharing = Array.filter(input.subscriptions, ({ harness }) =>
          Option.exists(Option.fromNullOr(tree.root.agent), (agent) => agent === harness),
        );
        return Array.length(sharing) === 1 ? Array.head(sharing) : Option.none();
      },
    );
  };

  const chains: ReadonlyArray<Chain> = Array.map(treesOf(input.sessions), (tree) => {
    const calls = within(callsBySession, tree.members);
    return { at: atOf(tree, calls), calls, subscription: subscriptionOf(tree), tree };
  });
  const chainOf = Record.fromIterableBy(chains, ({ tree }) => tree.root.id);

  const placements: ReadonlyArray<Placement> = choose(chains, (chain) =>
    Option.all({
      at: chain.at,
      fee: Option.flatMapNullishOr(chain.subscription, ({ fee }) => fee),
      subscription: chain.subscription,
    }).pipe(
      Option.map(({ at, fee, subscription }) => {
        const period = periodOf(fee, at, input.now);
        return {
          at,
          chain,
          key: `${subscription.id}|${DateTime.toEpochMillis(period.start)}`,
          period,
          subscription,
        };
      }),
    ),
  );
  const placementOf = Record.fromIterableBy(placements, ({ chain }) => chain.tree.root.id);
  const feeSessionsBySubscription = Record.map(
    Array.groupBy(placements, ({ subscription }) => subscription.id),
    (placed): ReadonlyArray<FeeSession> =>
      Array.map(placed, ({ at, chain, subscription }) => ({
        at,
        // A partial estimate understates the session, so the fee is not split on it.
        estimate: wholeUsdOf(estimateOfCalls(chain.calls, input.catalog)),
        id: chain.tree.root.id,
        subscription: subscription.id,
      })),
  );
  const splits = Record.fromEntries(
    Array.map(
      Array.dedupeWith(placements, (a, b) => a.key === b.key),
      ({ key, period, subscription }) =>
        [
          key,
          Option.fromNullOr(
            allocationOf(
              subscription,
              period,
              Option.getOrElse(Record.get(feeSessionsBySubscription, subscription.id), () => []),
            ),
          ),
        ] as const,
    ),
  );

  /** The fee allocated to a task: the share of each period's allocation its sessions hold, or null when any cannot be split. */
  const allocatedOf = (
    sessions: ReadonlyArray<{ readonly share: number; readonly chain: Chain }>,
  ): Allocation | null =>
    Option.getOrNull(
      Option.gen(function* () {
        const fed = Array.filter(sessions, ({ chain }) =>
          Option.exists(chain.subscription, ({ fee }) => fee !== undefined),
        );
        if (!Array.isReadonlyArrayNonEmpty(fed)) return yield* Option.none();
        const parts = yield* Option.all(
          Array.map(fed, ({ chain, share }) =>
            Option.gen(function* () {
              const placed = yield* Record.get(placementOf, chain.tree.root.id);
              const allocation = yield* Option.flatten(Record.get(splits, placed.key));
              const mine = yield* Array.findFirst(
                allocation.shares,
                ({ session }) => session === chain.tree.root.id,
              );
              return { allocation, amount: microDollars(mine.amount, share) };
            }),
          ),
        );
        const currencies = Array.dedupe(Array.map(parts, ({ allocation }) => allocation.currency));
        if (Array.length(currencies) !== 1) return yield* Option.none();
        return {
          currency: Array.headNonEmpty(currencies),
          method: Array.join(
            Array.dedupe(Array.map(parts, ({ allocation }) => allocation.method)),
            "; ",
          ),
          provisional: Array.some(parts, ({ allocation }) => allocation.provisional),
          usd: sumUsd(Array.map(parts, ({ amount }) => amount)),
        };
      }),
    );

  const of = (task: Pick<TraceTask, "attempts" | "id" | "usageEvents">): TaskUsage => {
    const costs: ReadonlyArray<Billed> = Array.appendAll(
      Array.map(task.attempts, (attempt) => ({
        // What the catalog would charge is an estimate, not a bill.
        cost: attempt.costSource === "reported" ? attempt.cost : null,
        session: attempt.session,
        subscription: attempt.route === "subscription",
      })),
      Array.map(task.usageEvents, (event) => ({
        cost: event.route === "subscription" ? null : event.cost,
        session: event.session,
        subscription: event.route === "subscription",
      })),
    );
    // Only the chains that can count for the task go to `taskUsageOf`, which it would otherwise search whole.
    const mine = Array.filter(
      chains,
      ({ tree }) =>
        tree.root.taskId === task.id ||
        Array.some(
          Option.getOrElse(Record.get(allocationsBySession, tree.root.id), () => []),
          ({ taskId }) => taskId === task.id,
        ),
    );
    const counted = choose(
      taskUsageOf(
        task.id,
        choose(
          Array.flatMap(mine, ({ tree }) => tree.members),
          (id) => Record.get(sessionsById, id),
        ),
        Array.flatMap(mine, ({ calls }) => calls),
        within(
          allocationsBySession,
          Array.map(mine, ({ tree }) => tree.root.id),
        ),
      ).sessions,
      ({ calls, sessionId, share }) =>
        Option.all({
          chain: Record.get(chainOf, sessionId),
          id: decodeSession(sessionId),
        }).pipe(Option.map(({ chain, id }) => ({ calls, chain, id, share }))),
    );
    const sessions = Array.map(counted, ({ calls, chain, id, share }): SessionUsage => ({
      billed: billedUsd(
        Array.filter(costs, ({ session }) => Array.contains(chain.tree.members, session)),
      ),
      byModel: byModelOf(calls),
      estimate: estimateOfCalls(calls, input.catalog),
      purpose: sessionKind(chain.tree.root),
      session: id,
      share,
    }));
    return {
      allocated: allocatedOf(counted),
      allowance: Array.flatMap(counted, ({ chain, share }): ReadonlyArray<AllowanceShare> =>
        choose(within(sharesBySession, chain.tree.members), (taken) =>
          Option.map(Option.fromNullOr(taken.percent), (percent) => ({
            allowance: taken.allowance,
            label: taken.label,
            note: taken.note,
            percent: sumUsd([microDollars(percent, share)]),
            resetsAt: taken.resetsAt,
          })),
        ),
      ),
      apiEstimate: Array.isReadonlyArrayNonEmpty(sessions)
        ? apiEstimateOf(sessions)
        : unknownEstimate,
      billed: {
        unknownAttempts: Array.length(
          Array.filter(costs, ({ cost, subscription }) => cost === null && !subscription),
        ),
        usd: billedUsd(costs),
      },
      sessions,
    };
  };
  return { account: allowance.account, of };
};
