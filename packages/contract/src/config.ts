import { Array, DateTime, Effect, Number, Option, Predicate, Schema } from "effect";

import { Route } from "./attempts.ts";
import { Reasoning, Slug } from "./manifest.ts";
import { MaxRefinementRounds } from "./refinement.ts";

/** The task categories the PRD names (`prd.outcomes.categories`), and what each is for. */
const CATEGORIES = Array.map(
  [
    { description: "Renames, moves and config changes", name: "mechanical" },
    { description: "New behaviour a person can use", name: "feature" },
    { description: "Interface and presentation", name: "ui" },
    { description: "Tests of existing behaviour", name: "test" },
    { description: "Data shapes, schemas and migrations", name: "schema" },
    { description: "Restructuring with no change in behaviour", name: "refactor" },
    { description: "Fixing a defect", name: "bugfix" },
    { description: "Documentation", name: "docs" },
  ],
  ({ description, name }) => ({ description, name: Schema.decodeSync(Slug)(name) }),
);

/** A category a plan's tasks may have (`spec.planning.task-categories`). */
export const Category = Schema.Struct({ description: Schema.String, name: Slug });
export type Category = typeof Category.Type;

/** The high-trust paths the PRD's human gate uses by default (`prd.human-gates`). */
const HUMAN_PATHS = [
  "**/migrations/**",
  "**/migrate/**",
  "**/auth/**",
  "**/payments/**",
  "infra/**",
  ".github/workflows/**",
];

/** A number in [0, 1], both ends included. */
const Unit = Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 }));

/** Files a restack rebuilds, so two tasks changing one do not conflict (`prd.conflicts.predicting`). */
const GENERATED_PATHS = ["pnpm-lock.yaml", "**/demo-trace.json", "packages/contract/schema/**"];

/** Files tasks only add lines to, such as an index of exports, which conflict little. */
const ADDITIVE_PATHS = ["**/index.ts"];

/**
 * The conflict scorer's fields (`spec.planning.conflict-scores`). `generated` and `additive` are
 * path patterns that match as `humanPaths` do; `high` is the score at which a pair counts as
 * likely to conflict; `history` is the number of commits read from the base branch; `hotspot` is
 * the number of parallel tasks sharing one file before judging asks about it.
 */
const Conflicts = Schema.Struct({
  additive: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<string>>(ADDITIVE_PATHS)),
  ),
  generated: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<string>>(GENERATED_PATHS)),
  ),
  high: Unit.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.5))),
  history: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(500)),
  ),
  hotspot: Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(3)),
  ),
});

/** A model name the manifest uses, and when to use it (`spec.contract.config`). */
const JUDGE_MODELS = {
  haiku: "Mechanical changes: a schema field, a rename, a command wired to existing code",
  sonnet: "Most tasks: a feature or service with its tests across a few files",
  opus: "Logic where a subtle bug costs a lot: derivation, ordering, redaction, concurrency",
};

/**
 * The planner's fields (`spec.contract.config`). `source` picks the agent CLI on the person's
 * machine or an API key. `cli` is read when `source` is "cli", and `provider` when it is "api".
 * `model` has no default: undefined leaves the choice to the CLI. `gatewayTokenEnv` names the
 * variable holding an AI Gateway token, never the token itself. `effort` is how hard the model
 * thinks when it writes spec sections (`spec`) and when it drafts tasks (`tasks`); the claude CLI
 * reads it, and a call with none runs at the CLI's own level.
 */
export const PlannerProvider = Schema.Literals([
  "anthropic",
  "openai",
  "openrouter",
  "openai-compatible",
]);
const PlannerFields = Schema.Struct({
  baseUrl: Schema.optionalKey(Schema.String),
  cli: Schema.Literals(["claude", "codex"]).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("claude" as const)),
  ),
  effort: Schema.optionalKey(
    Schema.Struct({
      spec: Schema.optionalKey(Reasoning),
      tasks: Schema.optionalKey(Reasoning),
    }),
  ),
  gatewayTokenEnv: Schema.optionalKey(Schema.String),
  keyEnv: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  provider: PlannerProvider.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("anthropic" as const)),
  ),
  small: Schema.optionalKey(Schema.String),
  source: Schema.Literals(["cli", "api"]).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("cli" as const)),
  ),
});

/** `planner.model` is required when `planner.source` is "api". */
const apiNeedsModel = Schema.makeFilter<typeof PlannerFields.Type>(({ model, source }) =>
  source === "api" && Predicate.isUndefined(model)
    ? "planner.model is required when planner.source is api"
    : undefined,
);

/**
 * `planner.baseUrl` is required when the provider is "openai-compatible". The provider is only
 * read when `planner.source` is "api", so the rule applies only then: a CLI planner ignores it.
 */
const compatibleNeedsBaseUrl = Schema.makeFilter<typeof PlannerFields.Type>(
  ({ baseUrl, provider, source }) =>
    source === "api" && provider === "openai-compatible" && Predicate.isUndefined(baseUrl)
      ? "planner.baseUrl is required when planner.source is api and planner.provider is openai-compatible"
      : undefined,
);

/**
 * `planner.baseUrl` is required when `planner.gatewayTokenEnv` is set and the source is "api": the
 * token is for the gateway, and a request that goes straight to a provider must not carry it. A CLI
 * planner ignores the field.
 */
const gatewayTokenNeedsBaseUrl = Schema.makeFilter<typeof PlannerFields.Type>(
  ({ baseUrl, gatewayTokenEnv, source }) =>
    source === "api" && Predicate.isNotUndefined(gatewayTokenEnv) && Predicate.isUndefined(baseUrl)
      ? "planner.baseUrl is required when planner.source is api and planner.gatewayTokenEnv is set"
      : undefined,
);

const Planner = PlannerFields.pipe(
  Schema.check(apiNeedsModel),
  Schema.check(compatibleNeedsBaseUrl),
  Schema.check(gatewayTokenNeedsBaseUrl),
);

/**
 * The judge's fields (`spec.contract.config`). `gatewayTokenEnv` names the variable holding a
 * Cloudflare AI Gateway token, never the token itself.
 */
const JudgeFields = Schema.Struct({
  automaticRouting: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  baseUrl: Schema.optionalKey(Schema.String),
  flag: Unit.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.3))),
  maxRounds: MaxRefinementRounds.pipe(Schema.withDecodingDefaultKey(Effect.succeed(2))),
  gatewayTokenEnv: Schema.optionalKey(Schema.String),
  /** The probability a rate or classify answer's label needs to count. */
  minProbability: Unit.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.5))),
  model: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("jev-1.14.0"))),
  models: Schema.Record(Schema.String, Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(JUDGE_MODELS)),
  ),
  pass: Unit.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.7))),
});

/** `judge.pass` must be greater than `judge.flag`. */
const passAboveFlag = Schema.makeFilter<{ readonly flag: number; readonly pass: number }>(
  ({ flag, pass }) =>
    Number.isGreaterThan(flag)(pass) ? undefined : "judge.pass must be greater than judge.flag",
);

/**
 * `judge.baseUrl` is required when `judge.gatewayTokenEnv` is set: the token is for the gateway,
 * and a request that goes straight to TypeSafe must not carry it.
 */
const judgeGatewayNeedsBaseUrl = Schema.makeFilter<typeof JudgeFields.Type>(
  ({ baseUrl, gatewayTokenEnv }) =>
    Predicate.isNotUndefined(gatewayTokenEnv) && Predicate.isUndefined(baseUrl)
      ? "judge.baseUrl is required when judge.gatewayTokenEnv is set"
      : undefined,
);

const Judge = JudgeFields.pipe(Schema.check(passAboveFlag), Schema.check(judgeGatewayNeedsBaseUrl));

const rate = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const effectiveDate = Schema.String.check(
  Schema.isPattern(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u),
  Schema.makeFilter(
    (day: string) =>
      Option.exists(DateTime.make(day), (date) => DateTime.formatIsoDateUtc(date) === day) ||
      "expected a calendar date",
  ),
);
const rates = {
  inputPerMTok: rate,
  cachedInputPerMTok: rate,
  outputPerMTok: rate,
};

export const Price = Schema.Struct({
  effective: effectiveDate,
  source: Schema.NonEmptyString,
  tier: Schema.optionalKey(Schema.NonEmptyString),
  ...rates,
  cacheWritePerMTok: Schema.optionalKey(rate),
  longContext: Schema.optionalKey(
    Schema.Struct({ above: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), ...rates }),
  ),
});
export type Price = typeof Price.Type;

export const CatalogModel = Schema.Struct({
  name: Schema.NonEmptyString,
  id: Schema.NonEmptyString,
  provider: Schema.NonEmptyString,
  reasoning: Schema.Array(Reasoning),
  description: Schema.String,
  harnesses: Schema.Array(Schema.NonEmptyString),
  routes: Schema.Array(Route),
  prices: Schema.Array(Price),
});
export type CatalogModel = typeof CatalogModel.Type;
export const Catalog = Schema.Struct({
  version: Schema.NonEmptyString,
  models: Schema.Array(CatalogModel),
});
export type Catalog = typeof Catalog.Type;
export const ModelAccess = Schema.Struct({
  route: Route,
  provider: Schema.NonEmptyString,
  models: Schema.Union([Schema.Literal("all"), Schema.Array(Schema.NonEmptyString)]),
  note: Schema.optionalKey(Schema.String),
});
export type ModelAccess = typeof ModelAccess.Type;
const positiveCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const Routing = Schema.Struct({
  adaptive: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  minTasks: positiveCount.pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
  window: positiveCount.pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
  explore: Unit.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  thresholds: Schema.Struct({
    firstPass: Unit.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.6))),
    hours: Schema.optionalKey(rate),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  catalog: Catalog.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({ version: "legacy", models: [] })),
  ),
  access: Schema.optionalKey(Schema.Array(ModelAccess)),
  harnesses: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  prefer: Schema.Struct({
    subscriptionsFirst: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    ceilingUsd: Schema.optionalKey(rate),
    faster: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
});

/**
 * `.cairn/config.json`. Every field has a default, so `{}` decodes to the defaults, and a
 * missing file is read as `{}`.
 */
const attemptLimit = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const overrides = Schema.Struct({
  maxAttempts: Schema.optionalKey(attemptLimit),
  maxCostUsd: Schema.optionalKey(rate),
});
const AttemptLimits = Schema.Struct({
  maxAttempts: attemptLimit.pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
  maxCostUsd: Schema.optionalKey(rate),
  tasks: Schema.Record(Schema.String, overrides).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({})),
  ),
});
export const Config = Schema.Struct({
  attempts: AttemptLimits.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  routing: Routing.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  categories: Schema.Array(Category).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(CATEGORIES)),
  ),
  conflicts: Conflicts.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  humanPaths: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(HUMAN_PATHS)),
  ),
  judge: Judge.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  planner: Planner.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  redact: Schema.Struct({
    deny: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<string>>([])),
    ),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  version: Schema.Literal(1).pipe(Schema.withDecodingDefaultKey(Effect.succeed(1 as const))),
});
export type Config = typeof Config.Type;

/** The `conflicts` block of a config. */
export type ConflictsConfig = Config["conflicts"];

export const ConfigJson = Schema.fromJsonString(Config);

/** The config a missing `.cairn/config.json` decodes to. */
export const defaultConfig: Config = Schema.decodeSync(Config)({});
