import { WellFormedText, type Subscription } from "@prddd/contract";
import {
  Array,
  BigDecimal,
  DateTime,
  Number,
  Option,
  Order,
  Record,
  Schema,
  String,
  Struct,
} from "effect";

/**
 * One rate-limit reading, with the session whose log reported it: an `allowance_snapshots` row,
 * whose times are ISO strings in the database.
 */
export const AllowanceSnapshot = Schema.Struct({
  allowanceId: WellFormedText,
  observedAt: Schema.DateTimeUtcFromString,
  resetsAt: Schema.DateTimeUtcFromString,
  sessionId: WellFormedText,
  usedPercent: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  windowMinutes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type AllowanceSnapshot = typeof AllowanceSnapshot.Type;

/** An allowance is one window of one subscription: `<subscription id>:<window>`. */
export const allowanceIdOf = (subscription: string, window: string) => `${subscription}:${window}`;

/** A stored session as the allowance sees it: when it ran, where that is known. */
export interface AllowanceSession {
  readonly id: string;
  readonly startedAt: DateTime.Utc | null;
  readonly endedAt: DateTime.Utc | null;
}

/** The account's use of one allowance, from its latest snapshot: every device and product counts. */
export interface AccountAllowance {
  readonly allowance: string;
  readonly label: "Account (all use)";
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly observedAt: DateTime.Utc;
  readonly resetsAt: DateTime.Utc;
  readonly windowMinutes: number;
}

/**
 * What one session took of one allowance, in percentage points. `percent` is the session's share,
 * claimed only when it can be attributed; `accountChange` is what the account used meanwhile, shown
 * as context when it cannot.
 */
export interface AllowanceShare {
  readonly session: string;
  readonly allowance: string;
  readonly label: string;
  readonly percent: number | null;
  readonly accountChange: number | null;
  readonly resetsAt: DateTime.Utc;
  readonly note: string;
}

export interface Allowance {
  readonly account: ReadonlyArray<AccountAllowance>;
  readonly shares: ReadonlyArray<AllowanceShare>;
}

// Codex reports `resets_at` from a countdown, so one window's reset time drifts by a second or so.
const RESET_DRIFT_MS = 60_000;

const byObserved = Order.mapInput(
  DateTime.Order,
  (snapshot: AllowanceSnapshot) => snapshot.observedAt,
);

const windowLabel = (minutes: number) =>
  minutes % 1440 === 0
    ? `${minutes / 1440}-day window`
    : minutes % 60 === 0
      ? `${minutes / 60}-hour window`
      : `${minutes}-minute window`;

/** A session's readings within one reset window, and what it used there. */
interface Segment {
  readonly resetsAt: DateTime.Utc;
  readonly last: AllowanceSnapshot;
  readonly points: number;
  readonly measured: boolean;
  readonly missing: boolean;
  readonly afterReset: boolean;
}

const replaceLast = (
  segments: Array.NonEmptyReadonlyArray<Segment>,
  segment: Segment,
): Array.NonEmptyReadonlyArray<Segment> => Array.append(Array.initNonEmpty(segments), segment);

/**
 * A session's readings of one allowance, in order, split at each reset. Within a window the use is
 * the rise from one reading to the next. After a reset it counts from zero, and what came between
 * the last reading before the reset and the reset is not seen. A fall within a window, or a reading
 * of an earlier window, is treated as a missing snapshot, so no part is negative.
 */
const segmentsOf = (
  run: Array.NonEmptyReadonlyArray<AllowanceSnapshot>,
): Array.NonEmptyReadonlyArray<Segment> => {
  const first = Array.headNonEmpty(run);
  const start: Array.NonEmptyReadonlyArray<Segment> = [
    {
      afterReset: false,
      last: first,
      measured: false,
      missing: false,
      points: 0,
      resetsAt: first.resetsAt,
    },
  ];
  return Array.reduce(Array.tailNonEmpty(run), start, (segments, next) => {
    const current = Array.lastNonEmpty(segments);
    const drift =
      DateTime.toEpochMillis(next.resetsAt) - DateTime.toEpochMillis(current.last.resetsAt);
    // A later reset time is a reset only once the earlier one has passed; before that it is a revised deadline of the same window.
    const reset =
      drift > RESET_DRIFT_MS &&
      DateTime.isGreaterThanOrEqualTo(next.observedAt, current.last.resetsAt);
    if (reset)
      return Array.append(segments, {
        afterReset: true,
        last: next,
        measured: true,
        missing: false,
        points: Number.max(next.usedPercent, 0),
        resetsAt: next.resetsAt,
      });
    if (drift < -RESET_DRIFT_MS || next.usedPercent < current.last.usedPercent)
      return replaceLast(segments, Struct.assign(current, { missing: true }));
    return replaceLast(
      segments,
      Struct.assign(current, {
        last: next,
        measured: true,
        points: current.points + next.usedPercent - current.last.usedPercent,
      }),
    );
  });
};

interface Span {
  readonly start: DateTime.Utc;
  readonly end: DateTime.Utc;
}

const overlaps = (a: Span, b: Span) =>
  DateTime.isLessThanOrEqualTo(a.start, b.end) && DateTime.isLessThanOrEqualTo(b.start, a.end);

/**
 * Account use of each allowance, and each session's consumption of the allowances it read. A
 * session's share is claimed only when its subscription is `exclusive` and no other session that
 * read the same allowance overlaps it in time: prddd cannot see other devices or products.
 */
export const allowanceOf = (
  snapshots: ReadonlyArray<AllowanceSnapshot>,
  sessions: ReadonlyArray<AllowanceSession>,
  subscriptions: ReadonlyArray<Subscription>,
): Allowance => {
  const byAllowance = Array.sortWith(
    Record.toEntries(
      Record.map(
        Array.groupBy(snapshots, (snapshot) => snapshot.allowanceId),
        (run) => Array.sort(run, byObserved),
      ),
    ),
    ([allowance]) => allowance,
    String.Order,
  );
  const account = Array.map(byAllowance, ([allowance, run]): AccountAllowance => {
    const latest = Array.lastNonEmpty(run);
    return {
      allowance,
      label: "Account (all use)",
      observedAt: latest.observedAt,
      remainingPercent: Number.clamp(100 - latest.usedPercent, { maximum: 100, minimum: 0 }),
      resetsAt: latest.resetsAt,
      usedPercent: latest.usedPercent,
      windowMinutes: latest.windowMinutes,
    };
  });
  const known = Record.fromIterableBy(sessions, (session) => session.id);
  const spanOf = (id: string, run: Array.NonEmptyReadonlyArray<AllowanceSnapshot>): Span => {
    const session = Record.get(known, id);
    const first = Array.headNonEmpty(run).observedAt;
    const last = Array.lastNonEmpty(run).observedAt;
    return {
      end: Option.match(
        Option.flatMapNullishOr(session, (s) => s.endedAt),
        {
          onNone: () => last,
          onSome: (ended) => DateTime.max(ended, last),
        },
      ),
      start: Option.match(
        Option.flatMapNullishOr(session, (s) => s.startedAt),
        {
          onNone: () => first,
          onSome: (started) => DateTime.min(started, first),
        },
      ),
    };
  };
  const shares = Array.flatMap(byAllowance, ([allowance, all]) => {
    const runs = Array.groupBy(all, (snapshot) => snapshot.sessionId);
    const spans = Record.map(runs, (run, id) => spanOf(id, run));
    const subscription = Array.findFirst(subscriptions, (candidate) =>
      String.startsWith(allowanceIdOf(candidate.id, ""))(allowance),
    );
    const rounding = Option.exists(subscription, (found) => found.harness === "codex")
      ? "±1 point: Codex reports whole percents."
      : "±1 point: the provider reports whole percents.";
    return Array.flatMap(sessions, (session) =>
      Option.match(Record.get(runs, session.id), {
        onNone: () => [],
        onSome: (run) => {
          const span = spanOf(session.id, run);
          const concurrent = Array.some(
            Record.toEntries(spans),
            ([other, otherSpan]) => other !== session.id && overlaps(span, otherSpan),
          );
          const exclusive = Option.exists(subscription, (found) => found.exclusive);
          const claimed = Array.getSomes([
            Option.isNone(subscription)
              ? Option.some(
                  "No configured subscription has this allowance, so no share is claimed.",
                )
              : exclusive
                ? Option.none()
                : Option.some(
                    "The subscription is not marked exclusive, so other devices or products may share it and no share is claimed.",
                  ),
            concurrent
              ? Option.some(
                  "Another session used this allowance at the same time, so no share is claimed.",
                )
              : Option.none(),
          ]);
          const segments = segmentsOf(run);
          const lastIndex = Array.length(segments) - 1;
          return Array.map(segments, (segment, index): AllowanceShare => {
            const why = Array.appendAll(
              claimed,
              Array.getSomes([
                segment.measured
                  ? Option.none()
                  : Option.some("No second reading in this window, so no change was measured."),
                segment.afterReset
                  ? Option.some(
                      "The window reset during the session; use after the reset counts from zero.",
                    )
                  : Option.none(),
                index < lastIndex
                  ? Option.some(
                      "The window reset during the session; use between the last reading and the reset is not seen.",
                    )
                  : Option.none(),
                segment.missing
                  ? Option.some(
                      "A lower reading within one window was treated as a missing snapshot.",
                    )
                  : Option.none(),
              ]),
            );
            const accountChange = segment.measured ? segment.points : null;
            return {
              accountChange,
              allowance,
              label: windowLabel(segment.last.windowMinutes),
              note: Array.join(Array.prepend(why, rounding), " "),
              percent: exclusive && !concurrent ? accountChange : null,
              resetsAt: segment.resetsAt,
              session: session.id,
            };
          });
        },
      }),
    );
  });
  return { account, shares };
};

/** A billing period: `open` while it has not ended, so what it allocates is provisional. */
export interface BillingPeriod {
  readonly start: DateTime.Utc;
  readonly end: DateTime.Utc;
  readonly open: boolean;
}

/** A session that may share a period's fee: its subscription, when it ran and its API-equivalent estimate. */
export interface FeeSession {
  readonly id: string;
  readonly subscription: string;
  readonly at: DateTime.Utc;
  readonly estimate: number | null;
}

/** A period's fee budget spread over its sessions. Neither a provider charge nor allowance consumed, and no cap. */
export interface FeeAllocation {
  readonly label: "Allocated subscription cost";
  readonly currency: string;
  readonly budget: number;
  readonly provisional: boolean;
  readonly method: string;
  readonly shares: ReadonlyArray<{ readonly session: string; readonly amount: number }>;
}

// Amounts are allocated in millionths of the fee's currency, so the shares add up to the budget.
const SCALE = 6;
const UNIT = BigDecimal.make(1n, SCALE);

const bySessionOrder = Order.combine(
  Order.mapInput(DateTime.Order, (session: FeeSession) => session.at),
  Order.mapInput(String.Order, (session: FeeSession) => session.id),
);

/**
 * `amount × share` of the subscription's fee for one period, spread over the period's sessions on
 * it in proportion to their API-equivalent estimates. Each session gets its share rounded down to a
 * millionth, and the millionths left go one each to the largest remainders, earliest session first
 * on a tie. No fee, an unknown estimate or a zero total gives null.
 */
export const allocationOf = (
  subscription: Subscription,
  period: BillingPeriod,
  sessions: ReadonlyArray<FeeSession>,
): FeeAllocation | null =>
  Option.getOrNull(
    Option.gen(function* () {
      const fee = yield* Option.fromUndefinedOr(subscription.fee);
      const included = Array.sort(
        Array.filter(
          sessions,
          (session) =>
            session.subscription === subscription.id &&
            DateTime.isGreaterThanOrEqualTo(session.at, period.start) &&
            DateTime.isLessThan(session.at, period.end),
        ),
        bySessionOrder,
      );
      const estimates = yield* Option.all(
        Array.map(included, (session) =>
          Option.flatMap(Option.fromNullOr(session.estimate), BigDecimal.fromNumber),
        ),
      );
      const total = BigDecimal.sumAll(estimates);
      if (!BigDecimal.isPositive(total)) return yield* Option.none();
      const budget = BigDecimal.round(
        BigDecimal.multiply(
          BigDecimal.fromNumberUnsafe(fee.amount),
          BigDecimal.fromNumberUnsafe(fee.share),
        ),
        { mode: "half-even", scale: SCALE },
      );
      const exact = yield* Option.all(
        Array.map(estimates, (estimate) =>
          BigDecimal.divide(BigDecimal.multiply(budget, estimate), total),
        ),
      );
      const floors = Array.map(exact, BigDecimal.floor(SCALE));
      const left = BigDecimal.subtract(budget, BigDecimal.sumAll(floors));
      const units = BigDecimal.toNumberUnsafe(yield* BigDecimal.divide(left, UNIT));
      const largest = Array.take(
        Array.sortWith(
          Array.map(Array.zip(exact, floors), ([value, floor], index) => ({
            index,
            rest: BigDecimal.subtract(value, floor),
          })),
          (entry: { readonly rest: BigDecimal.BigDecimal }) => entry.rest,
          Order.flip(BigDecimal.Order),
        ),
        units,
      );
      return {
        budget: BigDecimal.toNumberUnsafe(budget),
        currency: fee.currency,
        label: "Allocated subscription cost" as const,
        method: `fee × share, in proportion to API-equivalent estimates, ${Array.length(included)} sessions`,
        provisional: period.open,
        shares: Array.map(Array.zip(included, floors), ([session, floor], index) => ({
          amount: BigDecimal.toNumberUnsafe(
            Array.some(largest, (entry) => entry.index === index)
              ? BigDecimal.sum(floor, UNIT)
              : floor,
          ),
          session: session.id,
        })),
      };
    }),
  );
