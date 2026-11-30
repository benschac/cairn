import {
  Reasoning,
  type Catalog,
  type CatalogModel,
  type Config,
  type ModelAccess,
  type Price,
} from "@prddd/contract";
import { Array, DateTime, Option, Order, Record, String, Struct } from "effect";

/** Older configs listed only model names and descriptions, implicitly granting access to all of them. */
export const routingOf = ({ routing, judge, planner }: Config): Config["routing"] => {
  if (Array.isReadonlyArrayNonEmpty(routing.catalog.models)) return routing;
  const harness = planner.cli === "codex" ? "codex" : "claude-code";
  const named = Record.filter(judge.models, (_description, name) => String.isNonEmpty(name));
  const models = Array.map(Record.toEntries(named), ([name, description]): CatalogModel => ({
    name,
    id: name,
    description,
    provider: "legacy",
    reasoning: Reasoning.literals,
    routes: ["subscription"],
    harnesses: [harness],
    prices: [],
  }));
  const legacyAccess: ModelAccess = { provider: "legacy", route: "subscription", models: "all" };
  const { harnesses = [harness], access = [legacyAccess] } = routing;
  return Struct.assign(routing, {
    catalog: Struct.assign(routing.catalog, { models }),
    harnesses,
    access,
  });
};

export const eligibleOf = (
  catalog: Catalog,
  access: ReadonlyArray<ModelAccess> = [],
  harnesses: ReadonlyArray<string> = [],
): ReadonlyArray<CatalogModel> =>
  Array.filter(
    catalog.models,
    (model) =>
      Array.isReadonlyArrayNonEmpty(model.reasoning) &&
      Array.some(model.harnesses, (harness) => Array.contains(harnesses, harness)) &&
      Array.some(
        access,
        (grant) =>
          grant.provider === model.provider &&
          Array.contains(model.routes, grant.route) &&
          (grant.models === "all" ||
            Array.contains(grant.models, model.name) ||
            Array.contains(grant.models, model.id)),
      ),
  );

const byDate = Order.mapInput(Order.String, (price: Price) => price.effective);

/** The last applicable rate in chronological order, regardless of configuration order. */
export const priceOf = (
  model: CatalogModel,
  at: DateTime.Utc,
  tier?: string,
): Option.Option<Price> => {
  const date = DateTime.formatIsoDateUtc(at);
  return Array.last(
    Array.sort(
      Array.filter(model.prices, (price) => price.tier === tier && price.effective <= date),
      byDate,
    ),
  );
};
