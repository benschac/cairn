import { Array, DateTime, Effect, Number, Option, Predicate, Schema, String, pipe } from "effect";

import { Route } from "./attempts.ts";
import { Reasoning, Slug } from "./manifest.ts";
import { MaxRefinementRounds } from "./refinement.ts";

/**
 * Cloudflare AI Gateway (`spec.judging.cloudflare-ai-gateway`). `provider-key` sends the provider's
 * key, so the provider account is billed; `byok` sends none, and the gateway uses the key stored in
 * it; `unified` sends none, and the call is billed to the Cloudflare balance.
 */
export const GatewayBilling = Schema.Literals(["provider-key", "byok", "unified"]);
export type GatewayBilling = typeof GatewayBilling.Type;

/** The `gateway` block: which gateway, its token's variable, how calls are billed and logged. */
export const Gateway = Schema.Struct({
  accountId: Schema.NonEmptyString.annotate({
    description: "The Cloudflare account ID the gateway belongs to.",
  }),
  billing: GatewayBilling.annotate({
    description:
      "Who pays for a call. `provider-key` sends the provider's key, so the provider account is billed and its credits apply; `byok` sends no key, and the gateway uses the key stored in it; `unified` sends no key, and the call is billed to the Cloudflare balance, not to OpenAI credits.",
  }),
  id: Schema.NonEmptyString.annotate({ description: "The gateway's name." }),
  logging: Schema.Literals(["on", "off"]).annotate({
    description:
      "Whether the gateway may log request bodies, which carry repository content. Each request says so in its own header; retention is set in the gateway.",
  }),
  tokenEnv: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The name of the environment variable that holds the gateway token, never the token itself.",
    }),
  ),
});
export type Gateway = typeof Gateway.Type;

/** How API calls are sent: through the `gateway`, or straight to the provider. */
export const ApiRoute = Schema.Literals(["gateway", "direct"]);
export type ApiRoute = typeof ApiRoute.Type;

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
export const Category = Schema.Struct({
  description: Schema.String.annotate({
    description: "What the category covers. The planner's prompt lists it beside the name.",
  }),
  name: Slug.annotate({ description: "The category's name, as a task's `category` holds it." }),
});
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
  additive: Schema.Array(Schema.String)
    .annotate({
      description:
        "Path patterns, matched as `humanPaths` are, for files tasks only add lines to, such as an index of exports. Two tasks that both change one score low.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<string>>(ADDITIVE_PATHS))),
  generated: Schema.Array(Schema.String)
    .annotate({
      description:
        "Path patterns for files a restack rebuilds, such as a lockfile. Two tasks that both change one do not conflict over it.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<string>>(GENERATED_PATHS))),
  high: Unit.annotate({
    description:
      "The score, from 0 to 1, at which two tasks count as likely to conflict. `prd plan` stacks such a pair of new tasks one on the other when it can, and recommends an order when it cannot.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.5))),
  history: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description:
        "How many commits of the base branch to read to learn which files change together.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(500))),
  hotspot: Schema.Int.check(Schema.isGreaterThanOrEqualTo(2))
    .annotate({
      description:
        "How many tasks that can run at the same time must share one source file before planning checks whether the file can be split.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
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
  baseUrl: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Where to send API requests in place of the provider. Required when `provider` is `openai-compatible`. With `route` `gateway` it replaces the gateway's URL, and the `gateway` block's billing and logging still apply.",
    }),
  ),
  cli: Schema.Literals(["claude", "codex"])
    .annotate({ description: "The agent CLI that plans when `source` is `cli`." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed("claude" as const))),
  effort: Schema.optionalKey(
    Schema.Struct({
      spec: Schema.optionalKey(
        Reasoning.annotate({ description: "The level for writing spec sections." }),
      ),
      tasks: Schema.optionalKey(
        Reasoning.annotate({ description: "The level for drafting tasks." }),
      ),
    }).annotate({
      description:
        "How hard the model thinks at each planning step. Only the claude CLI reads it; a step with no level runs at the CLI's own.",
    }),
  ),
  gatewayTokenEnv: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The name of the environment variable that holds an AI Gateway token, never the token itself, in place of `gateway.tokenEnv`. Read only when `source` is `api` and `route` is `gateway`.",
    }),
  ),
  keyEnv: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The name of the environment variable that holds the API key, when it is not the provider's usual one.",
    }),
  ),
  model: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The model that plans. Required when `source` is `api`; with a CLI, leaving it out lets the CLI choose.",
    }),
  ),
  provider: PlannerProvider.annotate({
    description: "The API to call when `source` is `api`.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("anthropic" as const))),
  route: Schema.optionalKey(
    ApiRoute.annotate({
      description:
        "Required when `source` is `api`. `gateway` sends calls through the `gateway` block's Cloudflare AI Gateway; `direct` sends them to the provider.",
    }),
  ),
  small: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "A cheaper model for the small calls: indexing a section and splitting a section or a task. Defaults to `model`.",
    }),
  ),
  source: Schema.Literals(["cli", "api"])
    .annotate({
      description:
        "`cli` plans with an agent CLI on this machine, under its own sign-in; `api` calls a provider with an API key.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed("cli" as const))),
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
 * `planner.gatewayTokenEnv` is read only on a `gateway` route: the token is for the gateway, and a
 * direct call to a provider must not carry it. A CLI planner ignores the field.
 */
const gatewayTokenNeedsGatewayRoute = Schema.makeFilter<typeof PlannerFields.Type>(
  ({ gatewayTokenEnv, route, source }) =>
    source === "api" && Predicate.isNotUndefined(gatewayTokenEnv) && route !== "gateway"
      ? "planner.gatewayTokenEnv is set but planner.route is not gateway: a direct call must not carry the gateway token. Set planner.route to gateway, or remove planner.gatewayTokenEnv"
      : undefined,
);

/**
 * `planner.route` is required when `planner.source` is "api": direct is never chosen for a person.
 * A config written before the field fails here, and the message says what to add.
 */
const apiNeedsRoute = Schema.makeFilter<typeof PlannerFields.Type>(({ route, source }) =>
  source === "api" && Predicate.isUndefined(route)
    ? 'planner.route is required when planner.source is api: add "route": "gateway" to call through the Cloudflare AI Gateway in the gateway block, or "route": "direct" to call the provider'
    : undefined,
);

const Planner = PlannerFields.annotate({
  description: "The model that writes the spec and drafts the tasks.",
}).pipe(
  Schema.check(apiNeedsModel),
  Schema.check(apiNeedsRoute),
  Schema.check(compatibleNeedsBaseUrl),
  Schema.check(gatewayTokenNeedsGatewayRoute),
);

/**
 * The OpenAI Decisions provider's settings (`spec.judging.openai-decisions`). Its thresholds are its
 * own: they are never copied from `judge.pass`, `judge.flag` and `judge.minProbability`, which are
 * TypeSafe's, and its automatic routing stays off until a person has compared it with TypeSafe's.
 */
const OpenAiJudgeFields = Schema.Struct({
  automaticRouting: Schema.Boolean.annotate({
    description:
      "Whether OpenAI's confident choice of model changes a task's model. Off until a person has compared OpenAI's answers with TypeSafe's; when off, the choice is recorded and shown only.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  flag: Unit.annotate({
    description:
      "An OpenAI answer whose probability, or whose score scaled to 0 to 1, is below this is flagged. Must be less than `pass`.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.3))),
  keyEnv: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The name of the environment variable that holds the OpenAI API key, never the key itself. Defaults to `OPENAI_API_KEY`.",
    }),
  ),
  minProbability: Unit.annotate({
    description:
      "The score an OpenAI choice's label needs to count. Below it the answer is unsure, and the planner's choice stands. A choice's score is never read as a probability of success.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.5))),
  model: Schema.String.annotate({
    description:
      "The OpenAI decision model to ask, pinned to a version: a name with `latest` in it is refused.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("gpt-6-luna"))),
  pass: Unit.annotate({
    description:
      "An OpenAI answer whose probability, or whose score scaled to 0 to 1, is at or above this passes. Between `flag` and `pass` it is unsure.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.7))),
  route: Schema.optionalKey(
    ApiRoute.annotate({
      description:
        "Required when `judge.provider` is `openai`. `gateway` sends Decisions requests through the `gateway` block's Cloudflare AI Gateway, which is experimental until a real response has been checked; `direct` sends them to OpenAI.",
    }),
  ),
});

/** `judge.openai.model` is pinned: a floating alias would change what the thresholds mean. */
const openAiModelPinned = Schema.makeFilter<{ readonly model: string }>(({ model }) =>
  pipe(model, String.toLowerCase, String.includes("latest"))
    ? "judge.openai.model must be a pinned version, not latest"
    : undefined,
);

const OpenAiJudge = OpenAiJudgeFields.annotate({
  description: "The OpenAI Decisions provider, used when `judge.provider` is `openai`.",
}).pipe(Schema.check(openAiModelPinned));

/**
 * The judge's fields (`spec.contract.config`). `gatewayTokenEnv` names the variable holding a
 * Cloudflare AI Gateway token, never the token itself.
 */
const JudgeFields = Schema.Struct({
  automaticRouting: Schema.Boolean.annotate({
    description:
      "Whether TypeSafe's confident choice of model changes a task's model. When off, the choice is recorded and shown only. OpenAI has its own, `openai.automaticRouting`.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  baseUrl: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Where to send judge requests in place of TypeSafe, such as a Cloudflare AI Gateway. Required when `gatewayTokenEnv` is set.",
    }),
  ),
  flag: Unit.annotate({
    description: "An answer whose probability is below this is flagged. Must be less than `pass`.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.3))),
  maxRounds: MaxRefinementRounds.annotate({
    description:
      "The most rounds of judging the section size check and the task size check each run. Before the last round, what the judge confidently finds too large is split; what is still too large in the last round is flagged.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(2))),
  gatewayTokenEnv: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The name of the environment variable that holds an AI Gateway token, never the token itself. Needs `baseUrl`.",
    }),
  ),
  minProbability: Unit.annotate({
    description:
      "The probability a rated or classified answer's label needs to count. Below it the answer is unsure, and the planner's choice stands.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.5))),
  model: Schema.String.annotate({ description: "The TypeSafe decision model to ask." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("jev-1.14.0")),
  ),
  models: Schema.Record(Schema.String, Schema.String)
    .annotate({
      description:
        "The model names a task can use, each with when to use it. The judge chooses among them when `routing.catalog` has no models.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(JUDGE_MODELS))),
  openai: OpenAiJudge.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  pass: Unit.annotate({
    description:
      "An answer whose probability is at or above this passes. Between `flag` and `pass` it is unsure.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.7))),
  provider: Schema.Literals(["typesafe", "openai"])
    .annotate({
      description:
        "Which service answers the judge's questions. `pass`, `flag`, `minProbability`, `model` and `automaticRouting` here are TypeSafe's; the `openai` settings are OpenAI's, and thresholds are never copied between them.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed("typesafe" as const))),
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

/**
 * `judge.openai.pass` must be greater than `judge.openai.flag` when OpenAI is the provider. It is
 * checked there, with the provider that reads it, rather than on `openai` itself.
 */
const openAiPassAboveFlag = Schema.makeFilter<typeof JudgeFields.Type>(({ openai, provider }) =>
  provider === "openai" && !Number.isGreaterThan(openai.flag)(openai.pass)
    ? "judge.openai.pass must be greater than judge.openai.flag"
    : undefined,
);

/**
 * `judge.openai.route` is required when OpenAI is the provider. It is checked here rather than on
 * `openai`, which decodes to its defaults when TypeSafe answers.
 */
const openAiNeedsRoute = Schema.makeFilter<typeof JudgeFields.Type>(({ openai, provider }) =>
  provider === "openai" && Predicate.isUndefined(openai.route)
    ? 'judge.openai.route is required when judge.provider is openai: add "route": "gateway" to call through the Cloudflare AI Gateway in the gateway block, or "route": "direct" to call OpenAI'
    : undefined,
);

// Annotate before the checks: an annotation on a checked schema lands on its last check, and the
// generated JSON Schema leaves out a check with no JSON Schema form, its description with it.
const Judge = JudgeFields.annotate({
  description: "The decision model that checks the plan at each planning step.",
}).pipe(
  Schema.check(passAboveFlag),
  Schema.check(judgeGatewayNeedsBaseUrl),
  Schema.check(openAiPassAboveFlag),
  Schema.check(openAiNeedsRoute),
);

const rate = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const effectiveDate = Schema.String.annotate({
  description: "The date these rates took effect, as YYYY-MM-DD.",
}).check(
  Schema.isPattern(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u),
  Schema.makeFilter(
    (day: string) =>
      Option.exists(DateTime.make(day), (date) => DateTime.formatIsoDateUtc(date) === day) ||
      "expected a calendar date",
  ),
);
const rates = {
  inputPerMTok: rate.annotate({ description: "US dollars per million input tokens." }),
  cachedInputPerMTok: rate.annotate({ description: "US dollars per million cached input tokens." }),
  outputPerMTok: rate.annotate({ description: "US dollars per million output tokens." }),
};

export const Price = Schema.Struct({
  effective: effectiveDate,
  source: Schema.NonEmptyString.annotate({ description: "The page the rates came from." }),
  tier: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description: "The pricing tier the rates are for, when the provider has several.",
    }),
  ),
  ...rates,
  cacheWritePerMTok: Schema.optionalKey(
    rate.annotate({ description: "US dollars per million tokens written to the cache." }),
  ),
  longContext: Schema.optionalKey(
    Schema.Struct({
      above: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description: "The prompt length, in tokens, above which these rates apply.",
      }),
      ...rates,
    }).annotate({
      description: "The rates for a call whose prompt is longer than `above` tokens.",
    }),
  ),
});
export type Price = typeof Price.Type;

export const CatalogModel = Schema.Struct({
  name: Schema.NonEmptyString.annotate({
    description: "The name a task's `model` holds, such as `sonnet`.",
  }),
  id: Schema.NonEmptyString.annotate({
    description: "The provider's exact model ID, such as `claude-sonnet-5-5`.",
  }),
  provider: Schema.NonEmptyString.annotate({ description: "The provider that serves the model." }),
  reasoning: Schema.Array(Reasoning).annotate({
    description: "The reasoning levels the model supports.",
  }),
  description: Schema.String.annotate({
    description:
      "What the model is good at, in a sentence or two. The judge reads it when it chooses a task's model.",
  }),
  harnesses: Schema.Array(Schema.NonEmptyString).annotate({
    description: "The agent CLIs that can run the model, such as `claude-code` or `codex`.",
  }),
  routes: Schema.Array(Route).annotate({
    description:
      "The ways the model can be reached: `subscription`, `api`, `gateway` or `unified`.",
  }),
  prices: Schema.Array(Price).annotate({
    description: "The model's prices, each with the date it took effect.",
  }),
});
export type CatalogModel = typeof CatalogModel.Type;
export const Catalog = Schema.Struct({
  version: Schema.NonEmptyString.annotate({ description: "Which version of the catalog this is." }),
  models: Schema.Array(CatalogModel).annotate({
    description: "The models, each with its routes, harnesses and prices.",
  }),
});
export type Catalog = typeof Catalog.Type;
export const ModelAccess = Schema.Struct({
  route: Route.annotate({
    description: "How the models are reached: `subscription`, `api`, `gateway` or `unified`.",
  }),
  provider: Schema.NonEmptyString.annotate({ description: "The provider this access is with." }),
  models: Schema.Union([Schema.Literal("all"), Schema.Array(Schema.NonEmptyString)]).annotate({
    description: "The catalog names of the models it covers, or `all`.",
  }),
  note: Schema.optionalKey(
    Schema.String.annotate({ description: "A note for people, such as which account this is." }),
  ),
});
export type ModelAccess = typeof ModelAccess.Type;
const positiveCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const Routing = Schema.Struct({
  adaptive: Schema.Boolean.annotate({
    description:
      "Whether a recommendation from past results changes a task's model. When off, it is recorded and shown only.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  minTasks: positiveCount
    .annotate({
      description:
        "How many finished tasks in a category a candidate needs before its past results count. A candidate is one model ID at one reasoning level in one harness.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
  window: positiveCount
    .annotate({
      description:
        "How many of a candidate's latest finished tasks in a category its past results read.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
  explore: Unit.annotate({
    description:
      "The share of ungated tasks, from 0 to 1, whose recommendation is the second-ranked candidate, to gather evidence. It changes a task's model only when `adaptive` is on, and needs at least two ranked candidates. A hash of the task's ID picks the tasks, so every run picks the same ones.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  thresholds: Schema.Struct({
    firstPass: Unit.annotate({
      description: "The smallest share of its tasks a model must finish on the first attempt.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.6))),
    hours: Schema.optionalKey(
      rate.annotate({
        description: "The longest median time to finish a task, in hours. No limit when unset.",
      }),
    ),
  })
    .annotate({ description: "What a model's past results must reach for it to be recommended." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  catalog: Catalog.annotate({
    description:
      "The models tasks can be routed to. With no models, it is built from `judge.models`.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({ version: "legacy", models: [] }))),
  access: Schema.optionalKey(
    Schema.Array(ModelAccess).annotate({
      description:
        "The routes and providers this machine can reach models through. A catalog model needs one to be chosen.",
    }),
  ),
  harnesses: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString).annotate({
      description:
        "The agent CLIs this machine can start, such as `claude-code`, `codex` or `pi`. A catalog model needs one to be chosen.",
    }),
  ),
  prefer: Schema.Struct({
    subscriptionsFirst: Schema.Boolean.annotate({
      description:
        "Put models reached through a subscription ahead of the others. Recommended from past results, they are ordered by API-equivalent cost per verified task; chosen by the judge, by its score.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    ceilingUsd: Schema.optionalKey(
      rate.annotate({
        description:
          "A spending limit for choosing models, in US dollars per verified task. Recommendations from past results leave out a model whose known cost is above it and keep one with no known cost. While it is set, the judge chooses automatically only among models reached through a subscription or priced at zero, since a price alone cannot bound a task's cost. It does not cap what a task spends.",
      }),
    ),
    faster: Schema.Boolean.annotate({
      description:
        "Notes a preference for faster completion on the judge's recommendations. It does not change which model is chosen: no timing evidence is used yet.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  })
    .annotate({ description: "How a recommendation weighs subscriptions, cost and speed." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
});

/**
 * `.cairn/config.json`. Every field has a default, so `{}` decodes to the defaults, and a
 * missing file is read as `{}`.
 */
const attemptLimit = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const overrides = Schema.Struct({
  maxAttempts: Schema.optionalKey(
    attemptLimit.annotate({ description: "This task's attempt limit, in place of `maxAttempts`." }),
  ),
  maxCostUsd: Schema.optionalKey(
    rate.annotate({
      description: "This task's cost limit, in US dollars, in place of `maxCostUsd`.",
    }),
  ),
});
const AttemptLimits = Schema.Struct({
  maxAttempts: attemptLimit
    .annotate({
      description:
        "How many failed attempts end a task: it stays failed and the orchestrator does not start it again.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
  maxCostUsd: Schema.optionalKey(
    rate.annotate({
      description:
        "The known cost, in US dollars, at which a failed task ends the same way. No limit when unset.",
    }),
  ),
  tasks: Schema.Record(Schema.String, overrides)
    .annotate({
      description:
        "Limits for single tasks, by task ID, that replace `maxAttempts` or `maxCostUsd` for that task.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
});
const ConfigFields = Schema.Struct({
  attempts: AttemptLimits.annotate({
    description: "When a task that keeps failing stops being tried again.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  routing: Routing.annotate({
    description:
      "How tasks are matched to models: the models there are, what this machine can run, and what past results recommend.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  categories: Schema.Array(Category)
    .annotate({
      description:
        "The kinds of task a plan can have. Results are compared per category, and the judge checks each task's.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(CATEGORIES))),
  conflicts: Conflicts.annotate({
    description: "How planning scores the chance that two tasks change the same code.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  humanPaths: Schema.Array(Schema.String)
    .annotate({
      description:
        "Path patterns for high-trust files, such as migrations and auth. A task that changes a matching file waits for a person's approval.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(HUMAN_PATHS))),
  gateway: Schema.optionalKey(
    Gateway.annotate({
      description:
        "The Cloudflare AI Gateway that API calls go through when their route is `gateway`.",
    }),
  ),
  judge: Judge.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  planner: Planner.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  redact: Schema.Struct({
    deny: Schema.Array(Schema.String)
      .annotate({
        description:
          "Strings to redact from stored session logs, on top of the secrets prddd finds itself. A match inside a string value is replaced; a match in a JSON key, a number or another non-string value stops the session being stored.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<string>>([]))),
  })
    .annotate({ description: "What else to remove from session logs before they are stored." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  version: Schema.Literal(1)
    .annotate({ description: "The config format's version. 1 is the only one." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1 as const))),
});

/**
 * A `gateway` route needs the `gateway` block: its billing and logging apply to every request
 * through the gateway, and `planner.baseUrl`, when set, replaces only the gateway's URL. A CLI
 * planner reads no route.
 */
const plannerGatewayNeedsBlock = Schema.makeFilter<typeof ConfigFields.Type>(
  ({ gateway, planner }) =>
    planner.source === "api" && planner.route === "gateway" && Predicate.isUndefined(gateway)
      ? "planner.route is gateway, so the gateway block is required (accountId, id, billing and logging), with or without planner.baseUrl, which replaces only the gateway URL: add a gateway block, or set planner.route to direct"
      : undefined,
);

/** `judge.openai.route` "gateway" needs the `gateway` block when OpenAI is the judge. */
const judgeGatewayNeedsBlock = Schema.makeFilter<typeof ConfigFields.Type>(({ gateway, judge }) =>
  judge.provider === "openai" && judge.openai.route === "gateway" && Predicate.isUndefined(gateway)
    ? "judge.openai.route is gateway, so the gateway block is required (accountId, id, billing and logging): add a gateway block, or set judge.openai.route to direct"
    : undefined,
);

export const Config = ConfigFields.pipe(
  Schema.check(plannerGatewayNeedsBlock),
  Schema.check(judgeGatewayNeedsBlock),
);
export type Config = typeof Config.Type;

/** The `conflicts` block of a config. */
export type ConflictsConfig = Config["conflicts"];

export const ConfigJson = Schema.fromJsonString(Config);

/** The config a missing `.cairn/config.json` decodes to. */
export const defaultConfig: Config = Schema.decodeSync(Config)({});
