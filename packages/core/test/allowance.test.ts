import { Config, type Catalog, type Subscription } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, BigDecimal, DateTime, Exit, Number, Option, Schema, Struct } from "effect";
import { costOf } from "../src/attempts.ts";
import {
  allocationOf,
  allowanceOf,
  type AllowanceSnapshot,
  type BillingPeriod,
  type FeeSession,
} from "../src/allowance.ts";
import { codexRateLimitsOf } from "../src/codex-usage.ts";
import { estimateOf } from "../src/estimate.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);
const week = at("2026-11-08T00:00:00Z");
const nextWeek = at("2026-11-15T00:00:00Z");

const codexPro = (exclusive: boolean): Subscription => ({
  exclusive,
  harness: "codex",
  id: "codex-pro",
});

const reading = (
  sessionId: string,
  observedAt: string,
  usedPercent: number,
  resetsAt: DateTime.Utc = week,
): AllowanceSnapshot => ({
  allowanceId: "codex-pro:codex-10080m",
  observedAt: at(observedAt),
  resetsAt,
  sessionId,
  usedPercent,
  windowMinutes: 10080,
});

const session = (id: string) => ({ endedAt: null, id, startedAt: null });

it("a subscription session has an API-equivalent estimate while its billed cost stays null", () => {
  const catalog: Catalog = {
    models: [
      {
        description: "",
        harnesses: ["codex"],
        id: "gpt-6.1-sol",
        name: "sol",
        prices: [
          {
            cachedInputPerMTok: 0.25,
            effective: "2026-11-01",
            inputPerMTok: 2,
            outputPerMTok: 8,
            source: "test rate card",
          },
        ],
        provider: "openai",
        reasoning: ["high"],
        routes: ["subscription"],
      },
    ],
    version: "1",
  };
  const usage = { cacheWrite: null, cachedInput: 400, input: 1000, output: 100, reasoning: null };
  const billed = costOf(null, "subscription", usage, "sol", at("2026-11-05T00:00:00Z"), catalog);
  const estimate = estimateOf(
    [
      {
        at: "2026-11-05T00:00:00Z",
        cachedInput: 400,
        input: 1000,
        model: "gpt-6.1-sol",
        output: 100,
      },
    ],
    catalog,
  );
  expect(billed).toEqual({ cost: null, costSource: "unknown" });
  // 600 × 2 + 400 × 0.25 + 100 × 8 micro-dollars.
  expect(estimate.usd).toBe(0.0021);
});

it("an exclusive session alone in its window claims the change; an overlapping one claims nothing", () => {
  const alone = [
    reading("s_a", "2026-11-05T01:00:00Z", 10),
    reading("s_a", "2026-11-05T02:00:00Z", 13),
  ];
  const overlapping = Array.appendAll(alone, [
    reading("s_b", "2026-11-05T01:30:00Z", 11),
    reading("s_b", "2026-11-05T03:00:00Z", 14),
  ]);
  const sessions = [session("s_a"), session("s_b")];
  const solo = allowanceOf(alone, sessions, [codexPro(true)]);
  const shared = allowanceOf(overlapping, sessions, [codexPro(true)]);
  const unclaimed = allowanceOf(alone, sessions, [codexPro(false)]);
  expect(solo.shares).toEqual([
    expect.objectContaining({ accountChange: 3, percent: 3, session: "s_a" }),
  ]);
  expect(solo.shares[0]?.note).toContain("±1 point: Codex reports whole percents");
  expect(
    Array.map(shared.shares, ({ accountChange, percent }) => [accountChange, percent]),
  ).toEqual([
    [3, null],
    [3, null],
  ]);
  expect(shared.shares[0]?.note).toContain("Another session");
  expect(unclaimed.shares).toEqual([expect.objectContaining({ accountChange: 3, percent: null })]);
  expect(shared.account).toEqual([
    expect.objectContaining({
      allowance: "codex-pro:codex-10080m",
      label: "Account (all use)",
      remainingPercent: 86,
      usedPercent: 14,
    }),
  ]);
});

it("a session's known start and end count toward overlap", () => {
  const snapshots = [
    reading("s_a", "2026-11-05T01:00:00Z", 10),
    reading("s_a", "2026-11-05T02:00:00Z", 12),
    reading("s_b", "2026-11-05T04:00:00Z", 13),
  ];
  const later = { endedAt: null, id: "s_b", startedAt: at("2026-11-05T01:30:00Z") };
  const { shares } = allowanceOf(snapshots, [session("s_a"), later], [codexPro(true)]);
  expect(Array.map(shares, ({ percent, session: id }) => [id, percent])).toEqual([
    ["s_a", null],
    ["s_b", null],
  ]);
});

it("a reset between snapshots splits the change at the reset and none of it is negative", () => {
  const snapshots = [
    reading("s_a", "2026-11-07T22:00:00Z", 90),
    reading("s_a", "2026-11-07T23:00:00Z", 95),
    reading("s_a", "2026-11-08T01:00:00Z", 2, nextWeek),
    reading("s_a", "2026-11-08T02:00:00Z", 4, at("2026-11-15T00:00:01Z")),
  ];
  const { shares } = allowanceOf(snapshots, [session("s_a")], [codexPro(true)]);
  expect(Array.map(shares, ({ percent, resetsAt }) => [percent, resetsAt])).toEqual([
    [5, week],
    [4, nextWeek],
  ]);
  expect(Array.map(shares, ({ note }) => note)).toEqual([
    expect.stringContaining("between the last reading and the reset is not seen"),
    expect.stringContaining("counts from zero"),
  ]);
});

it("a later reset time seen before the old one passes is the same window", () => {
  const revised = [
    reading("s_a", "2026-11-07T19:00:00Z", 15, at("2026-11-07T20:00:00Z")),
    reading("s_a", "2026-11-07T19:30:00Z", 20, at("2026-11-07T20:02:00Z")),
  ];
  const { shares } = allowanceOf(revised, [session("s_a")], [codexPro(true)]);
  expect(Array.map(shares, ({ percent }) => percent)).toEqual([5]);
});

it("a fall within one window is a missing snapshot, and one snapshot measures nothing", () => {
  const fell = [
    reading("s_a", "2026-11-05T01:00:00Z", 10),
    reading("s_a", "2026-11-05T02:00:00Z", 8),
    reading("s_a", "2026-11-05T03:00:00Z", 12),
  ];
  const one = [reading("s_b", "2026-11-06T01:00:00Z", 20)];
  const onlyFell = [
    reading("s_c", "2026-11-07T01:00:00Z", 30),
    reading("s_c", "2026-11-07T02:00:00Z", 28),
  ];
  const { shares } = allowanceOf(
    Array.flatten([fell, one, onlyFell]),
    [session("s_a"), session("s_b"), session("s_c")],
    [codexPro(true)],
  );
  expect(Array.map(shares, ({ percent }) => percent)).toEqual([2, null, null]);
  expect(shares[0]?.note).toContain("missing snapshot");
  expect(shares[1]?.note).toContain("no change was measured");
  expect(shares[2]?.note).toContain("no change was measured");
});

it("a subscription id is used once in the config", () => {
  const twice = Schema.decodeUnknownExit(Config)({
    subscriptions: [
      { harness: "claude-code", id: "pro" },
      { harness: "codex", id: "pro" },
    ],
  });
  expect(Exit.isFailure(twice)).toBe(true);
});

it("separate windows of one subscription stay separate", () => {
  const daily = (observedAt: string, usedPercent: number) =>
    Struct.assign(reading("s_a", observedAt, usedPercent), {
      allowanceId: "codex-pro:codex-300m",
      windowMinutes: 300,
    });
  const { account, shares } = allowanceOf(
    [
      reading("s_a", "2026-11-05T01:00:00Z", 10),
      daily("2026-11-05T01:00:00Z", 40),
      reading("s_a", "2026-11-05T02:00:00Z", 11),
      daily("2026-11-05T02:00:00Z", 55),
    ],
    [session("s_a")],
    [codexPro(true)],
  );
  expect(Array.map(account, ({ allowance, usedPercent }) => [allowance, usedPercent])).toEqual([
    ["codex-pro:codex-10080m", 11],
    ["codex-pro:codex-300m", 55],
  ]);
  expect(Array.map(shares, ({ label, percent }) => [label, percent])).toEqual([
    ["7-day window", 1],
    ["5-hour window", 15],
  ]);
});

const Reading = Schema.Struct({
  minutes: Schema.Int.check(Schema.isBetween({ maximum: 600, minimum: 1 })),
  reset: Schema.Boolean,
  used: Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 0 })),
});

it.prop(
  "no run of readings, with resets and falls, gives negative consumption",
  [Schema.NonEmptyArray(Reading)],
  ([readings]) => {
    const [, snapshots] = Array.mapAccum(
      readings,
      { resets: week, time: at("2026-11-01T00:00:00Z") },
      (state, { minutes, reset, used }) => {
        const next = {
          resets: reset ? DateTime.add(state.resets, { days: 7 }) : state.resets,
          time: DateTime.add(state.time, { minutes }),
        };
        return [next, reading("s_a", DateTime.formatIso(next.time), used, next.resets)] as const;
      },
    );
    const { shares } = allowanceOf(snapshots, [session("s_a")], [codexPro(true)]);
    expect(
      Array.every(
        shares,
        ({ percent }) => Option.getOrElse(Option.fromNullOr(percent), () => 0) >= 0,
      ),
    ).toBe(true);
  },
);

const fee: Subscription = Struct.assign(codexPro(true), {
  fee: { amount: 200, currency: "USD", period: "month" as const, share: 0.35 },
});
const november: BillingPeriod = {
  end: at("2026-12-01T00:00:00Z"),
  open: false,
  start: at("2026-11-01T00:00:00Z"),
};
const feeSession = (id: string, estimate: number | null, day = 5): FeeSession => ({
  at: DateTime.add(november.start, { days: day }),
  estimate,
  id,
  subscription: "codex-pro",
});
const micros = (amount: number) => BigDecimal.fromNumberUnsafe(amount);

it("a closed period's budget is spread by estimate, the same on every run, and sums to it", () => {
  const sessions = [
    feeSession("s_c", 1, 7),
    feeSession("s_a", 1),
    feeSession("s_b", 1),
    feeSession("s_other", 5, 40),
    Struct.assign(feeSession("s_api", 9), { subscription: "openai-api" }),
  ];
  const allocation = allocationOf(fee, november, sessions);
  expect(allocation).toEqual({
    budget: 70,
    currency: "USD",
    label: "Allocated subscription cost",
    method: "fee × share, in proportion to API-equivalent estimates, 3 sessions",
    provisional: false,
    shares: [
      { amount: 23.333334, session: "s_a" },
      { amount: 23.333333, session: "s_b" },
      { amount: 23.333333, session: "s_c" },
    ],
  });
  expect(allocationOf(fee, november, Array.reverse(sessions))).toEqual(allocation);
  expect(allocationOf(fee, Struct.assign(november, { open: true }), sessions)?.provisional).toBe(
    true,
  );
});

const Estimate = Schema.Finite.check(Schema.isBetween({ maximum: 1000, minimum: 0.000001 }));

it.prop(
  "the shares of a period add up to its budget exactly",
  [
    Schema.NonEmptyArray(Estimate),
    Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 })),
  ],
  ([estimates, share]) => {
    const subscription = Struct.assign(fee, {
      fee: { amount: 199.99, currency: "EUR", period: "year" as const, share },
    });
    const sessions = Array.map(estimates, (estimate, i) => feeSession(`s_${i}`, estimate, i % 28));
    const allocation = allocationOf(subscription, november, sessions);
    const shares = Option.getOrThrow(Option.fromNullOr(allocation)).shares;
    expect(
      BigDecimal.equals(
        BigDecimal.sumAll(Array.map(shares, ({ amount }) => micros(amount))),
        micros(Option.getOrThrow(Option.fromNullOr(allocation)).budget),
      ),
    ).toBe(true);
    expect(Array.every(shares, ({ amount }) => amount >= 0)).toBe(true);
    expect(Array.length(shares)).toBe(Array.length(estimates));
    expect(Number.sumAll(Array.map(shares, ({ amount }) => amount))).toBeCloseTo(199.99 * share, 5);
  },
);

it("a missing estimate, a zero total or no fee gives null", () => {
  expect(allocationOf(fee, november, [feeSession("s_a", 2), feeSession("s_b", null)])).toBeNull();
  expect(allocationOf(fee, november, [feeSession("s_a", 0), feeSession("s_b", 0)])).toBeNull();
  expect(allocationOf(fee, november, [])).toBeNull();
  expect(allocationOf(codexPro(true), november, [feeSession("s_a", 2)])).toBeNull();
});

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const limits = (
  timestamp: string,
  primary: number,
  secondary: number | null,
  info: unknown = null,
) =>
  encode({
    payload: {
      info,
      rate_limits: {
        limit_id: "codex",
        primary: { resets_at: 1794842434, used_percent: primary, window_minutes: 10080 },
        secondary:
          secondary === null
            ? null
            : { resets_at: 1794500000, used_percent: secondary, window_minutes: 300 },
      },
      type: "token_count",
    },
    timestamp,
    type: "event_msg",
  });

it("an incomplete window does not hide the other one", () => {
  const event = encode({
    payload: {
      info: null,
      rate_limits: {
        limit_id: "codex",
        primary: { resets_at: 1794842434, used_percent: 14, window_minutes: 10080 },
        secondary: { resets_at: null, used_percent: 3, window_minutes: 300 },
      },
      type: "token_count",
    },
    timestamp: "2026-11-10T00:58:30.000Z",
    type: "event_msg",
  });
  expect(Array.map(codexRateLimitsOf(event), ({ window }) => window)).toEqual(["codex-10080m"]);
});

it("reads each reported window, keeping the first and last of a run of equal readings", () => {
  const log = Array.join(
    [
      limits("2026-11-10T00:58:30.000Z", 14, null),
      limits("2026-11-10T00:58:31.000Z", 14, 40),
      limits("2026-11-10T00:58:32.000Z", 14, 41),
      limits("2026-11-10T00:58:33.000Z", 14, 41),
      limits("2026-11-10T00:58:34.000Z", 15, 41),
      "not json",
    ],
    "\n",
  );
  const snapshots = codexRateLimitsOf(log);
  expect(
    Array.map(snapshots, ({ observedAt, usedPercent, window }) => [
      DateTime.formatIso(observedAt),
      window,
      usedPercent,
    ]),
  ).toEqual([
    ["2026-11-10T00:58:30.000Z", "codex-10080m", 14],
    ["2026-11-10T00:58:31.000Z", "codex-300m", 40],
    ["2026-11-10T00:58:32.000Z", "codex-300m", 41],
    ["2026-11-10T00:58:33.000Z", "codex-10080m", 14],
    ["2026-11-10T00:58:34.000Z", "codex-10080m", 15],
    ["2026-11-10T00:58:34.000Z", "codex-300m", 41],
  ]);
  expect(Option.map(Array.head(snapshots), ({ resetsAt }) => DateTime.formatIso(resetsAt))).toEqual(
    Option.some("2026-11-16T15:20:34.000Z"),
  );
});
