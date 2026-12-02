import type { Config as PrdddConfig } from "@prddd/contract";
import { AnthropicClient, AnthropicLanguageModel } from "@effect/ai-anthropic";
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai";
import {
  OpenAiClient as OpenAiCompatClient,
  OpenAiLanguageModel as OpenAiCompatLanguageModel,
} from "@effect/ai-openai-compat";
import { OpenRouterClient, OpenRouterLanguageModel } from "@effect/ai-openrouter";
import { TypeSafeClient, TypeSafeDecisionModel } from "@effect/ai-typesafe";
import {
  Array,
  Config,
  Context,
  Effect,
  FileSystem,
  Layer,
  Match,
  Option,
  Path,
  Redacted,
  Schema,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { LanguageModel } from "effect/ai";
import type { ChildProcessSpawner } from "effect/process";

import { CliNotFound, layer as cliLanguageModel } from "./cli-model.ts";
import { layer as openAiDecisionModel } from "./decision-openai.ts";

/** The environment variable the Anthropic provider's key is read from unless `planner.keyEnv` names another. */
export const ANTHROPIC_API_KEY = "ANTHROPIC_API_KEY";

/** The variable each `api` provider's key is read from unless `planner.keyEnv` names another (`spec.models`). */
export const DEFAULT_KEY_VARIABLES: Readonly<Record<PrdddConfig["planner"]["provider"], string>> = {
  anthropic: ANTHROPIC_API_KEY,
  openai: "OPENAI_API_KEY",
  "openai-compatible": "OPENAI_COMPATIBLE_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

/**
 * The environment variable the planner's key is read from, which the `Redactor` adds to its secret
 * set. None for the `cli` source, which reads no key.
 */
export const plannerKeyVariable = (config: PrdddConfig) =>
  Match.value(config.planner.source).pipe(
    Match.when("cli", () => Option.none<string>()),
    Match.when("api", () =>
      Option.some(
        Option.getOrElse(
          Option.fromUndefinedOr(config.planner.keyEnv),
          () => DEFAULT_KEY_VARIABLES[config.planner.provider],
        ),
      ),
    ),
    Match.exhaustive,
  );

/**
 * The key a model needs could not be read. The message names the variable and never holds a
 * value, so `prd plan` can print it and stop before it changes a file.
 */
export class ModelKeyError extends Schema.TaggedError<
  ModelKeyError,
  { readonly brand: unique symbol }
>()("ModelKeyError", {
  reason: Schema.String,
  variable: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

/** The configured planner cannot be built: its model is not set. */
export class ModelUnavailable extends Schema.TaggedError<
  ModelUnavailable,
  { readonly brand: unique symbol }
>()("ModelUnavailable", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

/** The planner's calls (`spec.planning.planner-service`). */
export const PlannerCall = Schema.Literals([
  "spec",
  "sections",
  "tasks",
  "splitSection",
  "splitTask",
  "index",
]);
export type PlannerCall = typeof PlannerCall.Type;

/** The calls that may use the cheaper `planner.small` model. */
const SMALL_CALLS: ReadonlyArray<PlannerCall> = ["index", "splitSection", "splitTask"];

/** Whether `call` is one of the small calls. The Planner has calls this module does not name. */
export const isSmallCall = (call: string) => Array.contains<string>(SMALL_CALLS, call);

/**
 * The model of the small calls (`spec.models`). The Planner uses it for them when it is provided,
 * and the `LanguageModel` when it is not, so a run with no `planner.small` builds one model.
 */
export class SmallLanguageModel extends Context.Service<
  SmallLanguageModel,
  LanguageModel.LanguageModel
>()("@prddd/cli/SmallLanguageModel") {}

/**
 * The model name for a call: `planner.small` for the small calls when it is set, and
 * `planner.model` otherwise. None leaves the choice to the CLI.
 */
export const modelNameFor = (config: Pick<PrdddConfig, "planner">, call: string) =>
  Option.orElse(
    isSmallCall(call) ? Option.fromUndefinedOr(config.planner.small) : Option.none(),
    () => Option.fromUndefinedOr(config.planner.model),
  );

/**
 * How hard the model thinks on a call: `planner.effort.spec` for the two calls that write spec
 * sections, `spec` on a first plan and `sections` after it, and `planner.effort.tasks` for the
 * `tasks` call. None for every other call, and for one the config sets no effort for.
 */
export const effortFor = (config: Pick<PrdddConfig, "planner">, call: string) =>
  Option.flatMap(Option.fromUndefinedOr(config.planner.effort), (effort) =>
    Match.value(call).pipe(
      Match.whenOr("spec", "sections", () => Option.fromUndefinedOr(effort.spec)),
      Match.when("tasks", () => Option.fromUndefinedOr(effort.tasks)),
      Match.orElse(() => Option.none()),
    ),
  );

/** A layer that fails when it is built. */
const unavailable = (reason: string) =>
  Layer.effect(LanguageModel.LanguageModel, Effect.fail(new ModelUnavailable({ reason })));

const missingKey = (variable: string) =>
  new ModelKeyError({
    reason: `${variable} is not set, or could not be read. The planner needs it to call its model: set it in your environment, or set planner.source to cli in .cairn/config.json.`,
    variable,
  });

/** The variable a provider's key is read from: `planner.keyEnv`, or the provider's own. */
const keyVariable = (config: PrdddConfig) =>
  Option.getOrElse(
    Option.fromUndefinedOr(config.planner.keyEnv),
    () => DEFAULT_KEY_VARIABLES[config.planner.provider],
  );

const missingGatewayToken = (variable: string) =>
  new ModelKeyError({
    reason: `${variable} is not set, or could not be read. planner.gatewayTokenEnv names it as the AI Gateway token: set it in your environment, or remove planner.gatewayTokenEnv from .cairn/config.json.`,
    variable,
  });

/** The header Cloudflare AI Gateway reads its token from. */
const GATEWAY_HEADER = "cf-aig-authorization";

/** Wraps a client so it sends the gateway token on every request. */
const withGatewayHeader = (token: Redacted.Redacted) =>
  HttpClient.mapRequest(
    HttpClientRequest.setHeader(GATEWAY_HEADER, `Bearer ${Redacted.value(token)}`),
  );

/** An `HttpClient` that sends the gateway token on every request of the client it wraps. */
const gatewayClient = (token: Redacted.Redacted) =>
  Layer.effect(HttpClient.HttpClient, Effect.map(HttpClient.HttpClient, withGatewayHeader(token)));

/**
 * `planner.gatewayTokenEnv` (`spec.models`): when it is set, `layer` gets an `HttpClient` that adds
 * `cf-aig-authorization: Bearer <token>` to every request, whichever provider it serves. The token
 * is read with `Config.Redacted` when the layer is built, and a missing variable is a
 * `ModelKeyError` naming it. When it is unset, `layer` is returned as it is.
 */
const withGatewayToken = <ROut, E, R>(config: PrdddConfig, layer: Layer.Layer<ROut, E, R>) =>
  Option.match(Option.fromUndefinedOr(config.planner.gatewayTokenEnv), {
    onNone: () => layer,
    onSome: (variable) =>
      Layer.unwrap(
        Config.Redacted(variable).pipe(
          Effect.mapError(() => missingGatewayToken(variable)),
          Effect.map((token) => layer.pipe(Layer.provide(gatewayClient(token)))),
        ),
      ),
  });

/** The key from the environment: a `ModelKeyError` naming the variable when it is not there. */
const requiredKey = (variable: string) =>
  Config.Redacted(variable).pipe(Effect.mapError(() => missingKey(variable)));

/** The key from the environment when it is there: a local endpoint needs none. */
const optionalKey = (variable: string) =>
  Config.Redacted(variable).pipe(
    Config.option,
    Effect.mapError(() => missingKey(variable)),
    Effect.map(Option.getOrUndefined),
  );

/**
 * The `api` providers (`planner.provider`): the provider's `model(name)` over its client. A client
 * reads its key, `planner.keyEnv` or the provider's own variable, when its layer is built, so a
 * command that never provides the layer never reads it, and building one without the key fails with
 * a `ModelKeyError`; `openai-compatible` treats a missing key as fine. `planner.baseUrl`, when set,
 * is each client's `apiUrl`, which routes calls through a proxy such as Cloudflare AI Gateway; the
 * provider's own host is the default, and `openai-compatible` has none, so the config requires it.
 */
const apiModel = (
  config: PrdddConfig,
  model: Option.Option<string>,
): Layer.Layer<
  LanguageModel.LanguageModel,
  ModelKeyError | ModelUnavailable,
  HttpClient.HttpClient
> => {
  const variable = keyVariable(config);
  const apiUrl = config.planner.baseUrl;
  return Option.match(model, {
    onNone: () => unavailable("planner.model is required when planner.source is api"),
    onSome: (name) =>
      Match.value(config.planner.provider).pipe(
        Match.when("anthropic", () =>
          AnthropicLanguageModel.model(name).pipe(
            Layer.provide(
              Layer.unwrap(
                requiredKey(variable).pipe(
                  Effect.map((apiKey) => AnthropicClient.layer({ apiKey, apiUrl })),
                ),
              ),
            ),
          ),
        ),
        Match.when("openai", () =>
          OpenAiLanguageModel.model(name).pipe(
            Layer.provide(
              Layer.unwrap(
                requiredKey(variable).pipe(
                  Effect.map((apiKey) => OpenAiClient.layer({ apiKey, apiUrl })),
                ),
              ),
            ),
          ),
        ),
        Match.when("openrouter", () =>
          OpenRouterLanguageModel.model(name).pipe(
            Layer.provide(
              Layer.unwrap(
                requiredKey(variable).pipe(
                  Effect.map((apiKey) => OpenRouterClient.layer({ apiKey, apiUrl })),
                ),
              ),
            ),
          ),
        ),
        Match.when("openai-compatible", () =>
          OpenAiCompatLanguageModel.model(name).pipe(
            Layer.provide(
              Layer.unwrap(
                optionalKey(variable).pipe(
                  Effect.map((apiKey) => OpenAiCompatClient.layer({ apiKey, apiUrl })),
                ),
              ),
            ),
          ),
        ),
        Match.exhaustive,
      ),
  });
};

/** What a planner layer can fail with, and what it needs to be built. */
type PlannerLayer = Layer.Layer<
  LanguageModel.LanguageModel,
  CliNotFound | ModelKeyError | ModelUnavailable,
  | HttpClient.HttpClient
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
>;

/**
 * The `LanguageModel` the planner uses for one call, from `planner.source`:
 *
 * - `cli`, the default: the person's agent CLI (`cli-model.ts`). It reads no key and looks for the
 *   CLI only when this layer is built. `claude` and `codex` both run without tools
 *   (`cli-model.ts` says how codex is isolated).
 * - `api`: the layer of `planner.provider`: `anthropic`, `openai`, `openrouter` or `openai-compatible`.
 *
 * The model name is `planner.small` for the small calls and `planner.model` otherwise
 * (`modelNameFor`). `environment` adds variables to the CLI's environment; a test sets `PATH`.
 */
export const languageModelFor = (
  config: PrdddConfig,
  call: PlannerCall,
  environment?: Readonly<Record<string, string>>,
): PlannerLayer => {
  const model = modelNameFor(config, call);
  return Match.value(config.planner.source).pipe(
    Match.when("cli", () =>
      Match.value(config.planner.cli).pipe(
        Match.whenOr("claude", "codex", (cli) =>
          cliLanguageModel({ cli, environment, model: Option.getOrUndefined(model) }),
        ),
        Match.exhaustive,
      ),
    ),
    Match.when("api", () => withGatewayToken(config, apiModel(config, model))),
    Match.exhaustive,
  );
};

/** The model for the calls that write: `languageModelFor` for `spec`, which `tasks` shares. */
export const languageModel = (config: PrdddConfig) => languageModelFor(config, "spec");

/**
 * The models of a plan run: `languageModel`, and `SmallLanguageModel` built from
 * `languageModelFor` for a small call when `planner.small` is set.
 */
export const plannerModels = (
  config: PrdddConfig,
  environment?: Readonly<Record<string, string>>,
) =>
  Layer.merge(
    languageModelFor(config, "spec", environment),
    Option.match(Option.fromUndefinedOr(config.planner.small), {
      onNone: () => Layer.empty,
      onSome: () =>
        Layer.effect(SmallLanguageModel, Effect.service(LanguageModel.LanguageModel)).pipe(
          Layer.provide(languageModelFor(config, "index", environment)),
        ),
    }),
  );

/** `plannerModels` over `fetch`: what the CLI composition root provides. */
export const livePlannerModels = (config: PrdddConfig) =>
  plannerModels(config).pipe(Layer.provide(FetchHttpClient.layer));

/** The environment variable the Judge's key is read from (`spec.models`). */
export const TYPESAFE_API_KEY = "TYPESAFE_API_KEY";

const missingJudgeKey = new ModelKeyError({
  reason: `${TYPESAFE_API_KEY} is not set, or could not be read. The judge needs it to call its model: set it in your environment, or set judge.gatewayTokenEnv and judge.baseUrl in .cairn/config.json to call TypeSafe through Cloudflare AI Gateway with a key stored there.`,
  variable: TYPESAFE_API_KEY,
});

const missingJudgeGatewayToken = (variable: string) =>
  new ModelKeyError({
    reason: `${variable} is not set, or could not be read. judge.gatewayTokenEnv names it as the AI Gateway token: set it in your environment, or remove judge.gatewayTokenEnv from .cairn/config.json.`,
    variable,
  });

/** The variable the OpenAI key is read from unless `judge.openai.keyEnv` names another. */
export const OPENAI_JUDGE_KEY = "OPENAI_API_KEY";

/** The variable the OpenAI judge's key is read from: `judge.openai.keyEnv`, or `OPENAI_API_KEY`. */
export const openAiJudgeKeyVariable = (config: PrdddConfig) =>
  Option.getOrElse(Option.fromUndefinedOr(config.judge.openai.keyEnv), () => OPENAI_JUDGE_KEY);

/**
 * Whether the judge can be built from the config and the environment (`spec.judging.checkpoints`).
 * With `judge.provider` `typesafe` that is `TYPESAFE_API_KEY` or `judge.gatewayTokenEnv`; with
 * `openai` it is the OpenAI key's variable.
 */
export const judgingAvailable = (config: PrdddConfig) =>
  Match.value(config.judge.provider).pipe(
    Match.when("typesafe", () =>
      Config.String(TYPESAFE_API_KEY).pipe(
        Config.option,
        Effect.map(
          (key) =>
            Option.isSome(key) ||
            Option.isSome(Option.fromUndefinedOr(config.judge.gatewayTokenEnv)),
        ),
      ),
    ),
    Match.when("openai", () =>
      Config.String(openAiJudgeKeyVariable(config)).pipe(Config.option, Effect.map(Option.isSome)),
    ),
    Match.exhaustive,
  );

/**
 * The TypeSafe client of `config`, its settings read from the environment when the layer is built.
 * Without `judge.gatewayTokenEnv`, `TYPESAFE_API_KEY` is required and sent as TypeSafe's bearer key.
 * With it, the gateway token goes in `cf-aig-authorization` on every request, and
 * `TYPESAFE_API_KEY` is optional: sent when set, and otherwise left to the key stored in the gateway.
 */
const typeSafeClient = (config: PrdddConfig) =>
  Layer.unwrap(
    Option.match(Option.fromUndefinedOr(config.judge.gatewayTokenEnv), {
      onNone: () =>
        Config.Redacted(TYPESAFE_API_KEY).pipe(
          Effect.mapError(() => missingJudgeKey),
          Effect.map((apiKey) => TypeSafeClient.layer({ apiKey, apiUrl: config.judge.baseUrl })),
        ),
      onSome: (variable) =>
        Effect.gen(function* () {
          const token = yield* Config.Redacted(variable).pipe(
            Effect.mapError(() => missingJudgeGatewayToken(variable)),
          );
          const apiKey = yield* Config.Redacted(TYPESAFE_API_KEY).pipe(Config.option);
          return TypeSafeClient.layer({
            apiKey: Option.getOrUndefined(apiKey),
            apiUrl: config.judge.baseUrl,
            transformClient: withGatewayHeader(token),
          });
        }),
    }),
  );

/**
 * The `DecisionModel` the Judge uses, by `judge.provider`. For `typesafe`:
 * `TypeSafeDecisionModel.model(judge.model)` over a TypeSafe
 * client, with `judge.model` passed as written (it defaults to the pinned `jev-1.14.0`, never
 * `jev-latest`). The client reads its key with `Config.Redacted` when this layer is built, so a
 * command that never provides it never reads one, and building it without the key fails with a
 * `ModelKeyError` naming the variable. `judge.baseUrl`, when set, is the client's `apiUrl`, which
 * routes calls through a proxy; TypeSafe's own host is the default. `judge.gatewayTokenEnv` sends a
 * Cloudflare AI Gateway token with every request (see `typeSafeClient`).
 */
const typeSafeDecisionModel = (config: PrdddConfig) =>
  TypeSafeDecisionModel.model(config.judge.model).pipe(Layer.provide(typeSafeClient(config)));

const missingOpenAiKey = (variable: string) =>
  new ModelKeyError({
    reason: `${variable} is not set, or could not be read. The judge needs it to call OpenAI because judge.provider is openai: set it in your environment, name another variable in judge.openai.keyEnv, or set judge.provider to typesafe in .cairn/config.json.`,
    variable,
  });

/**
 * The OpenAI `DecisionModel` (`spec.judging.openai-decisions`): `judge.openai.model` over the OpenAI
 * Decisions API, with the key read by `Config.Redacted` from `judge.openai.keyEnv`, or
 * `OPENAI_API_KEY`, when the layer is built. A missing key is a `ModelKeyError` naming the variable.
 */
const openAiDecisions = (config: PrdddConfig) => {
  const variable = openAiJudgeKeyVariable(config);
  return Layer.unwrap(
    Config.Redacted(variable).pipe(
      Effect.mapError(() => missingOpenAiKey(variable)),
      Effect.map((apiKey) => openAiDecisionModel({ apiKey, model: config.judge.openai.model })),
    ),
  );
};

export const decisionModel = (config: PrdddConfig) =>
  Match.value(config.judge.provider).pipe(
    Match.when("typesafe", () => typeSafeDecisionModel(config)),
    Match.when("openai", () => openAiDecisions(config)),
    Match.exhaustive,
  );

/** `decisionModel` over `fetch`: what the CLI composition root provides. */
export const liveDecisionModel = (config: PrdddConfig) =>
  decisionModel(config).pipe(Layer.provide(FetchHttpClient.layer));
