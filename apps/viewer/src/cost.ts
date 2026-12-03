import type {
  SessionId,
  SessionUsage,
  TaskId,
  TraceTask,
  UsageEstimate,
  UsagePurpose,
} from "@prddd/contract";
import { Array, BigDecimal, DateTime, Number, Option, Record, String } from "effect";

/**
 * What a task or a card cost, as the viewer says it (see spec.viewer.cost-on-the-graph). Every
 * figure is an API-equivalent estimate, never what a provider billed, and an estimate nothing
 * priced is unavailable, never `$0`.
 */

export const UNAVAILABLE = "Usage unavailable";

/** An amount to the cent, rounded as an exact decimal so a half cent rounds the same way every time. */
const centsOf = (amount: number): number =>
  BigDecimal.toNumberUnsafe(
    BigDecimal.round(
      BigDecimal.multiply(BigDecimal.fromNumberUnsafe(amount), BigDecimal.fromNumberUnsafe(100)),
      {
        mode: "half-even",
        scale: 0,
      },
    ),
  );

const plainText = (amount: number): string => {
  const cents = centsOf(amount);
  return `${(cents - (cents % 100)) / 100}.${String.padStart(2, "0")(`${cents % 100}`)}`;
};

/** Dollars to the cent. Under a cent it says so: a price that exists is never `$0.00`. */
export const usdText = (usd: number): string =>
  centsOf(usd) <= 0 && usd > 0 ? "<$0.01" : "$" + plainText(usd);

/** An amount in the currency a fee was configured in: dollars as `$20.00`, the rest as `20.00 EUR`. */
export const moneyText = (amount: number, currency: string): string =>
  currency === "USD" ? usdText(amount) : `${plainText(amount)} ${currency}`;

export const percentText = (percent: number): string => `${Number.round(percent, 1)}%`;

/** The estimate's dollars, when at least one call was priced. */
const pricedUsdOf = ({ coverage, usd }: UsageEstimate): Option.Option<number> =>
  coverage.priced > 0 ? Option.fromNullOr(usd) : Option.none();

/** Some call went unpriced, so the dollars are a floor. */
const isPartialEstimate = ({ coverage }: UsageEstimate): boolean =>
  coverage.priced < coverage.calls;

/**
 * The short label of an estimate: `API est. $0.42`, with `· partial` when some call went unpriced,
 * and `Usage unavailable` when nothing was priced.
 */
export const compactOf = (usage: {
  readonly apiEstimate: UsageEstimate;
  readonly sessions: ReadonlyArray<SessionUsage>;
}): string =>
  Option.match(pricedUsdOf(usage.apiEstimate), {
    onNone: () => UNAVAILABLE,
    onSome: (usd) =>
      `API est. ${usdText(usd)}${
        isPartialEstimate(usage.apiEstimate) ||
        Array.some(usage.sessions, ({ estimate }) => Option.isNone(pricedUsdOf(estimate)))
          ? " · partial"
          : ""
      }`,
  });

const dollars = BigDecimal.fromNumberUnsafe;

/** Rounded to the micro-dollar, as the trace rounds its sums, so a figure here is the trace's own. */
const microOf = (amount: BigDecimal.BigDecimal): number =>
  BigDecimal.toNumberUnsafe(BigDecimal.round(amount, { mode: "half-even", scale: 6 }));

/** What a session counts for in its task: the task's share of the estimate. */
export const attributedOf = ({ estimate, share }: SessionUsage): Option.Option<number> =>
  Option.map(pricedUsdOf(estimate), (usd) =>
    microOf(BigDecimal.multiply(dollars(usd), dollars(share))),
  );

/** A session's estimate as its task counts it, and the whole of it when the task has only a share. */
export const sessionCostTextOf = (session: SessionUsage): string =>
  Option.match(attributedOf(session), {
    onNone: () => UNAVAILABLE,
    onSome: (usd) =>
      `API est. ${usdText(usd)}${session.share < 1 ? ` of ${usdText(usd / session.share)}` : ""}${
        isPartialEstimate(session.estimate) ? " · partial" : ""
      }`,
  });

/** One session's part of one task's cost: its share of the session's estimate. */
export interface CostLine {
  readonly task: TaskId;
  readonly session: SessionId;
  readonly purpose: UsagePurpose;
  readonly share: number;
  readonly usd: Option.Option<number>;
  readonly isPartial: boolean;
}

/** What a spec card's tasks cost together, and how much of it is known. */
export interface CardCost {
  readonly usd: Option.Option<number>;
  readonly lines: ReadonlyArray<CostLine>;
  /** The tasks that have any priced session, of all the card's tasks. */
  readonly priced: number;
  readonly tasks: number;
  readonly isPartial: boolean;
}

/**
 * The sum of share × estimate over the distinct (session, task) pairs of the tasks: a session a
 * task names twice counts once, and a shared session counts only the task's share.
 */
export const cardCostOf = (tasks: ReadonlyArray<TraceTask>): CardCost => {
  const lines: ReadonlyArray<CostLine> = Array.dedupeWith(
    Array.flatMap(tasks, (task) =>
      Array.map(task.usage.sessions, (session): CostLine => ({
        isPartial:
          isPartialEstimate(session.estimate) || Option.isNone(pricedUsdOf(session.estimate)),
        purpose: session.purpose,
        session: session.session,
        share: session.share,
        task: task.id,
        usd: attributedOf(session),
      })),
    ),
    (a: CostLine, b: CostLine) => a.task === b.task && a.session === b.session,
  );
  const known = Array.getSomes(Array.map(lines, (line) => line.usd));
  const priced = Array.length(
    Array.filter(tasks, (task) =>
      Array.some(lines, (line) => line.task === task.id && Option.isSome(line.usd)),
    ),
  );
  return {
    isPartial: priced < Array.length(tasks) || Array.some(lines, (line) => line.isPartial),
    lines,
    priced,
    tasks: Array.length(tasks),
    usd: Array.match(known, {
      onEmpty: () => Option.none(),
      onNonEmpty: (parts) => Option.some(microOf(BigDecimal.sumAll(Array.map(parts, dollars)))),
    }),
  };
};

/** `API est. $0.42` for a card whose tasks have a price, with its coverage when it is partial. */
export const cardCostTextOf = (cost: CardCost): Option.Option<string> =>
  Option.map(
    cost.usd,
    (usd) =>
      `API est. ${usdText(usd)}${cost.isPartial ? ` · partial · ${coverageTextOf(cost)}` : ""}`,
  );

/** `1 of 2 tasks priced`. */
export const coverageTextOf = ({ priced, tasks }: CardCost): string =>
  `${priced} of ${tasks} tasks priced`;

/** What the tasks took of one allowance's window. */
export interface AllowanceUse {
  readonly allowance: string;
  readonly label: string;
  readonly resetsAt: DateTime.Utc;
  readonly percent: number;
}

/**
 * The attributable percents of the tasks, added only within one allowance and one reset time; each
 * keeps its own label. A share that could not be attributed adds nothing.
 */
export const allowanceOf = (tasks: ReadonlyArray<TraceTask>): ReadonlyArray<AllowanceUse> =>
  Array.getSomes(
    Array.map(
      Record.values(
        Array.groupBy(
          Array.flatMap(tasks, (task) => task.usage.allowance),
          (share) => `${share.allowance}\n${DateTime.formatIso(share.resetsAt)}`,
        ),
      ),
      (group) => {
        const first = Array.headNonEmpty(group);
        const percents = Array.getSomes(
          Array.map(group, (share) => Option.fromNullOr(share.percent)),
        );
        return Array.match(percents, {
          onEmpty: () => Option.none<AllowanceUse>(),
          onNonEmpty: (parts) =>
            Option.some({
              allowance: first.allowance,
              label: first.label,
              percent: Number.round(Number.sumAll(parts), 2),
              resetsAt: first.resetsAt,
            }),
        });
      },
    ),
  );

/** `3% of codex-pro weekly`: a percent always carries the allowance it is a part of. */
export const allowanceTextOf = ({
  label,
  percent,
}: {
  readonly label: string;
  readonly percent: number;
}): string => `${percentText(percent)} of ${label}`;

/** The detail panel's summary line: the estimate, then what the task took of each allowance. */
export const summaryOf = (task: TraceTask): string =>
  Array.join(
    Array.prepend(Array.map(allowanceOf([task]), allowanceTextOf), compactOf(task.usage)),
    " · ",
  );

/** A task's share of its session: `all of it` or `40% of it`. */
export const shareTextOf = (share: number): string =>
  share >= 1 ? "all of it" : `${percentText(share * 100)} of it`;
