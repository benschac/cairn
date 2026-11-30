import { CatalogModel, Config, Price } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, DateTime, Option, Record, Schema, Struct } from "effect";
import { eligibleOf, priceOf, routingOf } from "../src/catalog.ts";

it.prop("requires both a permitted route and an available harness", [CatalogModel], ([source]) => {
  const model = Struct.assign(source, {
    reasoning: ["high"] as const,
    routes: ["api"] as const,
    harnesses: ["codex"],
  });
  const catalog = { version: "1", models: [model] };
  const access = { route: "api" as const, provider: model.provider, models: [model.name] };
  expect(eligibleOf(catalog, [access], ["codex"])).toEqual([model]);
  expect(
    eligibleOf(catalog, [Struct.assign(access, { route: "subscription" as const })], ["codex"]),
  ).toEqual([]);
  expect(eligibleOf(catalog, [Struct.assign(access, { models: [] })], ["codex"])).toEqual([]);
  expect(eligibleOf(catalog, [access], [])).toEqual([]);
  expect(
    eligibleOf({ ...catalog, models: [{ ...model, reasoning: [] }] }, [access], ["codex"]),
  ).toEqual([]);
  expect(
    eligibleOf(
      catalog,
      [Struct.assign(access, { provider: model.provider + "-elsewhere" })],
      ["codex"],
    ),
  ).toEqual([]);
});

it("preserves the names and descriptions of a pre-catalog config without making up prices", () => {
  const config = Schema.decodeSync(Config)({
    judge: { models: { small: "edits", large: "design" } },
  });
  const { catalog, access, harnesses, prefer } = routingOf(config);
  const models = eligibleOf(catalog, access, harnesses);
  expect(Record.fromIterableWith(models, (model) => [model.name, model.description])).toEqual(
    config.judge.models,
  );
  expect(Array.every(models, (model) => Array.isReadonlyArrayEmpty(model.prices))).toBe(true);
  expect(prefer).toEqual({ subscriptionsFirst: true, faster: false });
});

const eligibleLegacy = (routing: NonNullable<(typeof Config.Encoded)["routing"]>) => {
  const config = Schema.decodeSync(Config)({
    judge: { models: { small: "edits", "": "invalid" } },
    routing,
  });
  const resolved = routingOf(config);
  return Array.map(
    eligibleOf(resolved.catalog, resolved.access, resolved.harnesses),
    (model) => model.name,
  );
};

it("keeps explicit runner restrictions when reading legacy model definitions", () => {
  expect(eligibleLegacy({})).toEqual(["small"]);
  expect(eligibleLegacy({ harnesses: ["pi"] })).toEqual([]);
  expect(eligibleLegacy({ harnesses: [] })).toEqual([]);
  expect(eligibleLegacy({ access: [] })).toEqual([]);
  expect(
    eligibleLegacy({ access: [{ provider: "legacy", route: "subscription", models: ["other"] }] }),
  ).toEqual([]);
});

const rateOn = (effective: string, inputPerMTok: number): Price => ({
  effective,
  source: "test",
  inputPerMTok,
  outputPerMTok: 2,
  cachedInputPerMTok: 0,
});

it.prop("looks up the most recent published price by UTC date", [CatalogModel], ([source]) => {
  const older = rateOn("2026-03-01", 1);
  const newer = rateOn("2026-04-01", 3);
  const model = Struct.assign(source, { prices: [newer, older] });
  expect(priceOf(model, DateTime.makeUnsafe("2026-02-01"))).toEqual(Option.none());
  expect(priceOf(model, DateTime.makeUnsafe("2026-03-31"))).toEqual(Option.some(older));
  expect(priceOf(model, DateTime.makeUnsafe("2026-04-01"))).toEqual(Option.some(newer));
});

it.prop(
  "selects only rates for the requested service tier before comparing dates",
  [CatalogModel],
  ([model]) => {
    const standard = rateOn("2026-03-01", 1);
    const priority = { ...rateOn("2026-03-01", 3), tier: "priority" };
    const later = { ...rateOn("2026-04-01", 4), tier: "priority" };
    const at = DateTime.makeUnsafe("2026-05-01");
    Array.forEach(
      [
        [priority, later, standard],
        [standard, later, priority],
      ],
      (prices) => {
        expect(priceOf({ ...model, prices }, at)).toEqual(Option.some(standard));
        expect(priceOf({ ...model, prices }, at, "priority")).toEqual(Option.some(later));
        expect(priceOf({ ...model, prices }, at, "unknown")).toEqual(Option.none());
      },
    );
  },
);

it("rejects an impossible price date and a negative token rate", () => {
  const price = {
    effective: "2024-02-29",
    inputPerMTok: 1,
    outputPerMTok: 2,
    cachedInputPerMTok: 0,
    source: "rate card",
  };
  expect(Schema.is(Price)(price)).toBe(true);
  expect(Schema.is(Price)({ ...price, effective: "2025-02-29" })).toBe(false);
  expect(Schema.is(Price)({ ...price, cachedInputPerMTok: -1 })).toBe(false);
});
