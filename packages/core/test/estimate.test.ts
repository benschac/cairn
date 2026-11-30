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
  expect(estimateOf([matched], rates).usd).toBe(250 / 1000000);
  expect(estimateOf([Struct.assign(matched, { input: 101 })], rates).usd).toBe(930 / 1000000);
  expect(estimateOf([{ ...matched, cacheWrite: 61 }], rates).usd).toBeNull();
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
    usd: 250 / 1000000,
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

it("leaves ambiguous IDs and ambiguous fallback names unpriced", () => {
  const a = model("small", [rate]);
  const b = { ...a, provider: "other", prices: [{ ...rate, inputPerMTok: 6 }] };
  Array.forEach(
    [
      [a, b],
      [b, a],
      [
        { ...a, id: "a" },
        { ...b, id: "b" },
      ],
    ],
    (models) => {
      expect(estimateOf([call], catalog(...models))).toMatchObject({
        usd: null,
        coverage: { priced: 0 },
      });
    },
  );
  expect(estimateOf([call], catalog(a, { ...b, id: "other" })).coverage.priced).toBe(1);
});

const priced = (usage: ReadonlyArray<CallUsage>, prices: Price) => {
  const result = estimateOf(usage, catalog(model("small", [prices])));
  expect(result.coverage.priced).toBe(Array.length(usage));
  if (result.usd === null) throw new Error("Expected priced usage");
  return result.usd;
};

const count = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }));
it.prop(
  "sums priced calls and never increases cost when one applicable rate falls",
  [Schema.NonEmptyArray(count), count],
  ([counts, price]) => {
    const unit = price / 100;
    const card = {
      ...rate,
      inputPerMTok: unit,
      cachedInputPerMTok: unit,
      cacheWritePerMTok: unit,
      outputPerMTok: unit,
    };
    const calls = Array.map(counts, (n) => ({
      ...call,
      input: n * 3,
      cachedInput: n,
      cacheWrite: n,
      output: n,
    }));
    const longContext = {
      above: 0,
      inputPerMTok: unit * 2,
      cachedInputPerMTok: unit * 2,
      outputPerMTok: unit * 2,
    };
    const longTotal = priced(calls, { ...card, longContext });
    Array.forEach(["inputPerMTok", "cachedInputPerMTok", "outputPerMTok"] as const, (field) =>
      expect(
        priced(calls, { ...card, longContext: { ...longContext, [field]: unit } }),
      ).toBeLessThanOrEqual(longTotal),
    );
    const total = priced(calls, card);
    expect(total).toBe(
      N.sumAll(Array.map(calls, (c) => Math.round(priced([c], card) * 1000000))) / 1000000,
    );
    Array.forEach(
      ["inputPerMTok", "cachedInputPerMTok", "cacheWritePerMTok", "outputPerMTok"] as const,
      (field) => expect(priced(calls, { ...card, [field]: unit / 2 })).toBeLessThanOrEqual(total),
    );
  },
);
