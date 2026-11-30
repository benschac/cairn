import {
  Reasoning,
  type Catalog,
  type CatalogModel,
  type Config,
  type ModelAccess,
  type Price,
} from "@prddd/contract";
import { Array, DateTime, Option, Order, Record, Struct } from "effect";

/** Older configs listed only model names and descriptions, implicitly granting access to all of them. */
export const routingOf = ({ routing, judge, planner }: Config): Config["routing"] => {
  if (Array.isReadonlyArrayNonEmpty(routing.catalog.models)) return routing;
  const harness = planner.cli === "codex" ? "codex" : "claude-code";
  const models = Array.map(Record.toEntries(judge.models), ([name, description]): CatalogModel => ({
    name,
    id: name,
    description,
    provider: "legacy",
    reasoning: Reasoning.literals,
    routes: ["subscription"],
    harnesses: [harness],
    prices: [],
  }));
  return Struct.assign(routing, {
    catalog: Struct.assign(routing.catalog, { models }),
    harnesses: [harness],
    access: [
      { provider: "legacy", route: "subscription", models: "all" },
    ] satisfies ReadonlyArray<ModelAccess>,
  });
};

export const eligibleOf = (
  catalog: Catalog,
  access: ReadonlyArray<ModelAccess>,
  harnesses: ReadonlyArray<string>,
): ReadonlyArray<CatalogModel> =>
  Array.filter(
    catalog.models,
    (model) =>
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
export const priceOf = (model: CatalogModel, at: DateTime.Utc): Option.Option<Price> => {
  const date = DateTime.formatIsoDateUtc(at);
  return Array.last(
    Array.sort(
      Array.filter(model.prices, (price) => price.effective <= date),
      byDate,
    ),
  );
};
