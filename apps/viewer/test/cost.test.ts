import { UiStruct } from "@effect/ui";
import {
  SessionId,
  TaskId,
  type AllowanceShare,
  type SessionUsage,
  type TraceTask,
  type UsageEstimate,
} from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, DateTime, Number, Option, Schema } from "effect";

import {
  allowanceOf,
  allowanceTextOf,
  cardCostOf,
  compactOf,
  moneyText,
  sessionCostTextOf,
  usdText,
} from "../src/cost.ts";
import { demoTrace } from "../src/demo.ts";

const base: TraceTask = Option.getOrThrow(Array.head(demoTrace.tasks));

const estimateOf = (usd: number | null, calls = 2, priced = calls): UsageEstimate => ({
  assumptions: [],
  coverage: { calls, priced },
  excluded: [],
  sources: [],
  usd,
});

const sessionId = Schema.decodeSync(SessionId);

const sessionOf = (id: string, usd: number | null, share = 1): SessionUsage => ({
  billed: null,
  byModel: [],
  estimate: estimateOf(usd, 2, usd === null ? 0 : 2),
  purpose: "attempt",
  session: sessionId(id),
  share,
});

/** A task whose usage is these sessions, with the estimate they add up to. */
const taskOf = (id: string, sessions: ReadonlyArray<SessionUsage>): TraceTask =>
  UiStruct.evolve(base, {
    id: () => Schema.decodeSync(TaskId)(id),
    usage: (usage) =>
      UiStruct.evolve(usage, {
        apiEstimate: () =>
          estimateOf(
            Array.match(
              Array.getSomes(
                Array.map(sessions, ({ estimate, share }) =>
                  Option.map(Option.fromNullOr(estimate.usd), (usd) => usd * share),
                ),
              ),
              { onEmpty: () => null, onNonEmpty: (parts) => Number.sumAll(parts) },
            ),
          ),
        sessions: () => sessions,
      }),
  });

const allowanceShareOf = (
  allowance: string,
  resetsAt: string,
  percent: number | null,
): AllowanceShare => ({
  allowance,
  label: `${allowance} weekly`,
  note: "",
  percent,
  resetsAt: DateTime.makeUnsafe(resetsAt),
});

const compact = (apiEstimate: UsageEstimate) => compactOf({ apiEstimate, sessions: [] });

it("an estimate nothing priced is unavailable, never zero", () => {
  expect(compact(estimateOf(null, 0, 0))).toBe("Usage unavailable");
  expect(compact(estimateOf(null, 3, 0))).toBe("Usage unavailable");
  // A dollar figure over no priced call is not a price.
  expect(compact(estimateOf(0, 3, 0))).toBe("Usage unavailable");
});

it("a complete estimate is the label, and a partial one says so", () => {
  expect(compact(estimateOf(0.42, 4, 4))).toBe("API est. $0.42");
  expect(compact(estimateOf(0.42, 4, 3))).toBe("API est. $0.42 · partial");
});

it("a task with a session that reports no usage is partial, whatever the others priced", () => {
  const empty = sessionOf("s_bbbbbb", null);
  expect(
    compactOf({
      apiEstimate: estimateOf(0.42, 4, 4),
      sessions: [sessionOf("s_aaaaaa", 0.42), empty],
    }),
  ).toBe("API est. $0.42 · partial");
});

it("a fee in another currency keeps its currency, and a half cent rounds up to the even cent", () => {
  expect(moneyText(20, "EUR")).toBe("20.00 EUR");
  expect(moneyText(20, "USD")).toBe("$20.00");
  expect(usdText(1.255)).toBe("$1.26");
});

it("a shared session shows the task's part and the whole", () => {
  expect(sessionCostTextOf(sessionOf("s_aaaaaa", 0.2, 0.5))).toBe("API est. $0.10 of $0.20");
  expect(sessionCostTextOf(sessionOf("s_aaaaaa", null))).toBe("Usage unavailable");
});

it("a price under a cent is not shown as zero", () => {
  expect(usdText(0.004)).toBe("<$0.01");
  expect(usdText(0.4)).toBe("$0.40");
  expect(usdText(12)).toBe("$12.00");
  expect(usdText(1234.567)).toBe("$1234.57");
});

const cents = Schema.Int.check(Schema.isBetween({ maximum: 100000, minimum: 0 }));
const shares = Schema.Literals([0.25, 0.5, 1]);
const ids = Schema.Literals(["s_aaaaaa", "s_bbbbbb", "s_cccccc", "s_dddddd"]);
const sessions = Schema.Array(
  Schema.Struct({ cents: Schema.NullOr(cents), id: ids, share: shares }),
);

const sessionsOf = (rows: typeof sessions.Type) =>
  Array.map(rows, (row) =>
    sessionOf(
      row.id,
      Option.getOrNull(Option.map(Option.fromNullOr(row.cents), (c) => c / 100)),
      row.share,
    ),
  );

it.prop("repeating a session does not raise the card's cost", [sessions], ([rows]) => {
  const once = cardCostOf([taskOf("t1", sessionsOf(rows))]);
  const twice = cardCostOf([taskOf("t1", Array.appendAll(sessionsOf(rows), sessionsOf(rows)))]);
  expect(twice.usd).toStrictEqual(once.usd);
  expect(Array.length(twice.lines)).toBe(Array.length(once.lines));
});

it.prop(
  "a card's cost never exceeds the sum of its tasks' estimates",
  [sessions, sessions],
  ([a, b]) => {
    const tasks = [taskOf("t1", sessionsOf(a)), taskOf("t2", sessionsOf(b))];
    const sum = Number.sumAll(
      Array.getSomes(Array.map(tasks, (task) => Option.fromNullOr(task.usage.apiEstimate.usd))),
    );
    expect(Option.getOrElse(cardCostOf(tasks).usd, () => 0)).toBeLessThanOrEqual(sum + 1e-6);
  },
);

it("a card counts a shared session at its share and says how many tasks are priced", () => {
  const cost = cardCostOf([
    taskOf("t1", [sessionOf("s_aaaaaa", 0.2, 0.5)]),
    taskOf("t2", [sessionOf("s_bbbbbb", null)]),
  ]);
  expect(cost.usd).toStrictEqual(Option.some(0.1));
  expect([cost.priced, cost.tasks, cost.isPartial]).toStrictEqual([1, 2, true]);
});

it("percents of one allowance add up within a reset time and stay apart across resets", () => {
  const first = allowanceShareOf("codex-pro", "2026-12-05T00:00:00Z", 1.5);
  const second = allowanceShareOf("codex-pro", "2026-12-05T00:00:00Z", 1.5);
  const later = allowanceShareOf("codex-pro", "2026-12-12T00:00:00Z", 2);
  const other = allowanceShareOf("claude-max", "2026-12-05T00:00:00Z", 4);
  const unattributed = allowanceShareOf("claude-max", "2026-12-05T00:00:00Z", null);
  const tasks = Array.map([[first, other], [second, unattributed], [later]], (each) =>
    UiStruct.evolve(base, {
      usage: (usage) => UiStruct.evolve(usage, { allowance: () => each }),
    }),
  );
  const uses = allowanceOf(tasks);
  expect(Array.map(uses, ({ allowance, percent }) => [allowance, percent])).toStrictEqual([
    ["codex-pro", 3],
    ["claude-max", 4],
    ["codex-pro", 2],
  ]);
  expect(Array.map(uses, allowanceTextOf)).toStrictEqual([
    "3% of codex-pro weekly",
    "4% of claude-max weekly",
    "2% of codex-pro weekly",
  ]);
});
