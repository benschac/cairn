import type { Catalog, CatalogModel, Price } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, Number as N, Schema, Struct } from "effect";
import { estimateOf, type CallUsage } from "../src/estimate.ts";

const rate: Price = {
  effective: "2026-05-01",
  source: "test rate card",
  inputPerMTok: 3,
  cachedInputPerMTok: 1,
  outputPerMTok: 4,
};
const model = (id: string, prices: ReadonlyArray<Price>): CatalogModel => ({
  name: id,
  id,
  description: "",
  provider: "test",
  reasoning: [],
  harnesses: [],
  routes: ["api"],
  prices,
});
const catalog = (...models: CatalogModel[]): Catalog => ({ version: "1", models });
const call = {
  at: "2026-05-01T13:00:00Z",
  model: "small",
  input: 100,
  cachedInput: 40,
  output: 10,
  reasoningTokens: 7,
  reasoning: "high",
};

it("prices each model and date independently and counts reasoning only in output", () => {
  const late = Struct.assign(rate, { effective: "2026-06-01", inputPerMTok: 5 });
  const rates = catalog(
    model("small", [late, rate]),
    model("large", [Struct.assign(rate, { cachedInputPerMTok: 2 })]),
  );
  const calls = [
    call,
    Struct.assign(call, { at: "2026-06-01T00:00:00Z" }),
    Struct.assign(call, { model: "large" }),
  ];
  const estimate = estimateOf(calls, rates);
  expect(estimate.usd).toBe((260 + 380 + 300) / 1000000);
  expect(estimate.coverage).toEqual({ calls: 3, priced: 3 });
  expect(estimate.sources).toHaveLength(3);
  expect(estimate.assumptions).toEqual(["Unreported cache writes are not charged."]);
  expect(estimateOf(calls, rates)).toEqual(estimate);
});

it("applies only matching tier and long-context rates and charges reported writes", () => {
  const priority = Struct.assign(rate, {
    tier: "priority",
    cacheWritePerMTok: 2,
    longContext: { above: 100, inputPerMTok: 10, cachedInputPerMTok: 5, outputPerMTok: 20 },
  });
  const rates = catalog(model("small", [priority, rate]));
  const matched = Struct.assign(call, { tier: "priority", cacheWrite: 10 });
  expect(estimateOf([matched], rates).usd).toBe(280 / 1000000);
  expect(estimateOf([Struct.assign(matched, { input: 101 })], rates).usd).toBe(1030 / 1000000);
  const unknowns: CallUsage[] = [
    Struct.assign(call, { tier: "flex" }),
    Struct.assign(call, { model: null }),
    Struct.assign(call, { at: "2026-04-30" }),
    Struct.assign(call, { cacheWrite: 1 }),
    Struct.assign(call, { model: "absent" }),
  ];
  expect(estimateOf(unknowns, rates)).toMatchObject({
    usd: null,
    coverage: { calls: 5, priced: 0 },
    sources: [],
  });
  expect(estimateOf(Array.prepend(unknowns, matched), rates)).toMatchObject({
    usd: 280 / 1000000,
    coverage: { calls: 6, priced: 1 },
  });
});

it("rounds the sum of fractional charges once per call", () => {
  const rates = catalog(
    model("small", [
      Struct.assign(rate, { inputPerMTok: 0.29, cachedInputPerMTok: 0.31, outputPerMTok: 0.9 }),
    ]),
  );
  const tiny = Struct.assign(call, { input: 2, cachedInput: 1, output: 1 });
  expect(estimateOf([tiny, tiny], rates).usd).toBe(0.000004);
});

const cards = (unit: number) =>
  catalog(
    model("small", [
      Struct.assign(rate, {
        inputPerMTok: unit,
        outputPerMTok: unit,
        cachedInputPerMTok: unit,
      }),
    ]),
  );

const count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }));
it.prop(
  "sums call estimates at micro-dollar precision, and cheaper rates never raise the total",
  [Schema.NonEmptyArray(count), count],
  ([counts, price]) => {
    const calls = Array.map(counts, (n) => Struct.assign(call, { input: n, cachedInput: 0 }));
    const rates = cards(price / 100);
    const total = estimateOf(calls, rates);
    const micros = N.sumAll(
      Array.map(calls, (c) => Math.round(Number(estimateOf([c], rates).usd) * 1000000)),
    );
    expect(total.usd).toBe(micros / 1000000);
    expect(Number(estimateOf(calls, cards(price / 200)).usd)).toBeLessThanOrEqual(
      Number(total.usd),
    );
  },
);
