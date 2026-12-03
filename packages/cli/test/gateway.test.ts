import { Config as PrdddConfig } from "@prddd/contract";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  ConfigProvider,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Schema,
  String,
} from "effect";
import { Decision, LanguageModel } from "effect/ai";
import { Headers, HttpClientResponse } from "effect/http";
import type { HttpClientRequest } from "effect/http";

import { UNIFIED_BILLING, judgeLine } from "../src/commands/plan.ts";
import { GATEWAY_NOT_SERVED } from "../src/decision-openai.ts";
import { Judge, JudgeError } from "../src/judge.ts";
import {
  GATEWAY_HEADER,
  GATEWAY_LOG_HEADER,
  GATEWAY_NO_WHOLESALE_HEADER,
  decisionModel,
  gatewayUrl,
  judgingAvailable,
  languageModel,
  plannerRoute,
} from "../src/models.ts";
import answered from "./fixtures/openai-decisions/answers.json" with { type: "json" };
import { Wire } from "./fixtures/recording-client.ts";
import type { Answer } from "./fixtures/recording-client.ts";

/**
 * Cloudflare AI Gateway (`spec.judging.cloudflare-ai-gateway`). Nothing here reads a real key or
 * touches the network: the environment is a `ConfigProvider` built from a record, and the gateway
 * is a stub `HttpClient` that records each request.
 */
const FAKE_KEY = "test-key";
const TOKEN_VARIABLE = "PRDDD_AI_GATEWAY_TOKEN";
const FAKE_TOKEN = "test-token";

const environment = (env: Record<string, string>) =>
  ConfigProvider.layer(ConfigProvider.fromEnvRecord(env));

const configOf = Schema.decodeUnknownSync(PrdddConfig);
const decodeExit = Schema.decodeUnknownExit(PrdddConfig);
const refusal = (input: unknown) => globalThis.String(decodeExit(input));

const Billing = Schema.Literals(["provider-key", "byok", "unified"]);
const Logging = Schema.Literals(["on", "off"]);
/** The providers whose host the gateway URL replaces; `openai-compatible` always has a `baseUrl`. */
const HostedProvider = Schema.Literals(["anthropic", "openai", "openrouter"]);
/** An account ID or gateway name as Cloudflare shows it: nothing a URL would have to escape. */
const Name = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,30}$/u));

/** The header each provider's key goes in. */
const KEY_HEADERS = {
  anthropic: "x-api-key",
  openai: "authorization",
  openrouter: "authorization",
} as const;

const KEY_VARIABLES = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
} as const;

const gatewayBlock = (
  billing: typeof Billing.Type,
  logging: typeof Logging.Type,
  accountId = "acct",
  id = "gw",
) => ({ accountId, billing, id, logging, tokenEnv: TOKEN_VARIABLE });

const plannerThrough = (
  provider: typeof HostedProvider.Type,
  gateway: ReturnType<typeof gatewayBlock>,
  baseUrl?: string,
) =>
  configOf({
    gateway,
    planner: {
      ...(Predicate.isUndefined(baseUrl) ? {} : { baseUrl }),
      model: "test-model",
      provider,
      route: "gateway",
      source: "api",
    },
  });

const judgeThrough = (gateway: ReturnType<typeof gatewayBlock>) =>
  configOf({ gateway, judge: { openai: { route: "gateway" }, provider: "openai" } });

/** An answer no provider can read: the request is what these tests look at. */
const refuses: Answer = (request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({}, { status: 500 })));

/** Every request the planner of `config` sent for one call, after the call failed on `answer`. */
const plannerRequests = (config: PrdddConfig, env: Record<string, string>) =>
  Effect.gen(function* () {
    yield* Effect.ignore(LanguageModel.generateText({ prompt: "a prd" }));
    return yield* Effect.flatMap(Wire, (wire) => wire.seen);
  }).pipe(
    Effect.provide(
      languageModel(config).pipe(
        Layer.provide([environment(env), NodeServices.layer]),
        Layer.provideMerge(Wire.client(refuses)),
      ),
    ),
  );

/** The one request a planner call sent. */
const plannerRequest = (config: PrdddConfig, env: Record<string, string>) =>
  Effect.flatMap(plannerRequests(config, env), (requests) =>
    Option.match(Array.head(requests), {
      onNone: () => Effect.die("the stub saw no request"),
      onSome: Effect.succeed,
    }),
  );

const Definition = Decision.make({
  decisions: { urgent: Decision.probability({ instructions: "The message is time-sensitive" }) },
  input: Schema.Struct({ text: Schema.String }),
});

/** A `Judge` over the OpenAI layer of `config`, the environment `env` and a gateway that answers `answer`. */
const judging = (config: PrdddConfig, env: Record<string, string>, answer: Answer) =>
  Judge.layerWith(config).pipe(
    Layer.provide(decisionModel(config).pipe(Layer.provide(environment(env)))),
    Layer.provideMerge(Wire.client(answer)),
  );

/** What the judge's requests carried, and how asking ended, when the gateway answers `answer`. */
const judgeAsked = (config: PrdddConfig, env: Record<string, string>, answer: Answer) =>
  Effect.gen(function* () {
    const judge = yield* Judge;
    const exit = yield* Effect.exit(
      judge.ask(Definition, [{ input: { text: "now" }, label: "prd.cli" }]),
    );
    const requests = yield* Effect.flatMap(Wire, (wire) => wire.seen);
    return { exit, requests };
  }).pipe(Effect.provide(judging(config, env, answer)));

/** A gateway that answers every request with `status` and `body`. */
const answering =
  (status: number, body: unknown): Answer =>
  (request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body, { status })));

/** The answers of the OpenAI fixture to the question it was asked: a gateway that serves `/decisions`. */
const serving: Answer = (request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      Response.json({
        ...answered,
        answers: [{ name: "urgent", probability: 0.9, type: "predicate" }],
      }),
    ),
  );

const header = (request: HttpClientRequest.HttpClientRequest, name: string) =>
  Headers.get(request.headers, name);

/** Whether judging can be built from `config` with nothing in the environment. */
const availableWithNoKey = (config: PrdddConfig) =>
  judgingAvailable(config).pipe(Effect.provide(environment({})));

const withToken = (variable: string) => ({ [variable]: FAKE_KEY, [TOKEN_VARIABLE]: FAKE_TOKEN });

it.effect.prop(
  "the gateway URL is built from the config, for every api provider and the OpenAI judge",
  [HostedProvider, Name, Name],
  ([provider, accountId, id]) =>
    Effect.gen(function* () {
      const gateway = gatewayBlock("provider-key", "off", accountId, id);
      const expected = `https://gateway.ai.cloudflare.com/v1/${accountId}/${id}/${provider}/`;
      const planned = yield* plannerRequest(
        plannerThrough(provider, gateway),
        withToken(KEY_VARIABLES[provider]),
      );
      expect(String.startsWith(expected)(planned.url)).toBe(true);
      expect(String.startsWith(gatewayUrl(gateway, provider))(planned.url)).toBe(true);

      const { requests } = yield* judgeAsked(
        judgeThrough(gateway),
        withToken("OPENAI_API_KEY"),
        serving,
      );
      expect(Array.map(requests, (request) => request.url)).toEqual([
        `https://gateway.ai.cloudflare.com/v1/${accountId}/${id}/openai/decisions`,
      ]);
    }),
);

it.effect("planner.baseUrl replaces the gateway URL and keeps the gateway's headers", () =>
  Effect.gen(function* () {
    const request = yield* plannerRequest(
      plannerThrough("openai", gatewayBlock("provider-key", "off"), "https://ai.example.test/v1"),
      withToken("OPENAI_API_KEY"),
    );
    expect(String.startsWith("https://ai.example.test/v1/")(request.url)).toBe(true);
    expect(header(request, GATEWAY_HEADER)).toEqual(Option.some(`Bearer ${FAKE_TOKEN}`));
    expect(header(request, GATEWAY_LOG_HEADER)).toEqual(Option.some("false"));
  }),
);

it.effect.prop(
  "provider-key sends the provider's own key header, and byok and unified send none",
  [HostedProvider, Billing],
  ([provider, billing]) =>
    Effect.gen(function* () {
      const request = yield* plannerRequest(
        plannerThrough(provider, gatewayBlock(billing, "off")),
        withToken(KEY_VARIABLES[provider]),
      );
      const key = header(request, KEY_HEADERS[provider]);
      expect(Option.isSome(key)).toBe(billing === "provider-key");
      if (Option.isSome(key)) {
        expect(String.includes(FAKE_KEY)(key.value)).toBe(true);
      }
      expect(header(request, GATEWAY_HEADER)).toEqual(Option.some(`Bearer ${FAKE_TOKEN}`));
      // A byok request refuses Unified Billing, so the gateway never bills it under another mode.
      expect(header(request, GATEWAY_NO_WHOLESALE_HEADER)).toEqual(
        billing === "byok" ? Option.some("true") : Option.none(),
      );

      const { requests } = yield* judgeAsked(
        judgeThrough(gatewayBlock(billing, "off")),
        withToken("OPENAI_API_KEY"),
        serving,
      );
      expect(Array.map(requests, (sent) => Option.isSome(header(sent, "authorization")))).toEqual([
        billing === "provider-key",
      ]);
    }),
);

it.effect("byok and unified need no provider key: none is read, and judging is available", () =>
  Effect.gen(function* () {
    const unified = judgeThrough(gatewayBlock("unified", "off"));
    const byKey = judgeThrough(gatewayBlock("provider-key", "off"));
    expect([yield* availableWithNoKey(unified), yield* availableWithNoKey(byKey)]).toEqual([
      true,
      false,
    ]);

    const request = yield* plannerRequest(plannerThrough("anthropic", gatewayBlock("byok", "on")), {
      [TOKEN_VARIABLE]: FAKE_TOKEN,
    });
    expect(header(request, "x-api-key")).toEqual(Option.none());
  }),
);

it.effect.prop(
  "the logging header follows logging on every request",
  [HostedProvider, Logging],
  ([provider, logging]) =>
    Effect.gen(function* () {
      const expected = Option.some(logging === "on" ? "true" : "false");
      const planned = yield* plannerRequest(
        plannerThrough(provider, gatewayBlock("provider-key", logging)),
        withToken(KEY_VARIABLES[provider]),
      );
      expect(header(planned, GATEWAY_LOG_HEADER)).toEqual(expected);
      const { requests } = yield* judgeAsked(
        judgeThrough(gatewayBlock("unified", logging)),
        withToken("OPENAI_API_KEY"),
        serving,
      );
      expect(Array.map(requests, (sent) => header(sent, GATEWAY_LOG_HEADER))).toEqual([expected]);
    }),
);

it.effect("a direct route sends no gateway header and goes to the provider", () =>
  Effect.gen(function* () {
    const config = configOf({
      gateway: gatewayBlock("unified", "off"),
      planner: { model: "test-model", provider: "openai", route: "direct", source: "api" },
    });
    const request = yield* plannerRequest(config, withToken("OPENAI_API_KEY"));
    expect(String.startsWith("https://api.openai.com/v1/")(request.url)).toBe(true);
    expect(header(request, GATEWAY_HEADER)).toEqual(Option.none());
    expect(header(request, GATEWAY_LOG_HEADER)).toEqual(Option.none());
    expect(header(request, "authorization")).toEqual(Option.some(`Bearer ${FAKE_KEY}`));
    expect(plannerRoute(config)).toBe("api");
  }),
);

it.prop(
  "an api planner with no route fails to decode, naming the field and both values",
  [Billing],
  ([billing]) => {
    const reason = refusal({
      gateway: gatewayBlock(billing, "off"),
      planner: { model: "m", source: "api" },
    });
    expect(reason).toContain("planner.route is required");
    expect(reason).toContain('"route": "gateway"');
    expect(reason).toContain('"route": "direct"');
  },
);

it("an OpenAI judge with no judge.openai.route fails to decode, naming the field and both values", () => {
  const reason = refusal({ judge: { provider: "openai" } });
  expect(reason).toContain("judge.openai.route is required");
  expect(reason).toContain('"route": "gateway"');
  expect(reason).toContain('"route": "direct"');
  expect(
    Exit.isSuccess(decodeExit({ judge: { openai: { route: "direct" }, provider: "openai" } })),
  ).toBe(true);
});

it("a gateway route with no gateway block and no baseUrl fails to decode, naming both", () => {
  const planner = refusal({ planner: { model: "m", route: "gateway", source: "api" } });
  expect(planner).toContain("gateway block");
  expect(planner).toContain("planner.baseUrl");
  const judge = refusal({ judge: { openai: { route: "gateway" }, provider: "openai" } });
  expect(judge).toContain("gateway block");
  // billing and logging are required in the block.
  const partial = { accountId: "a", id: "g" };
  expect(Exit.isFailure(decodeExit({ gateway: partial }))).toBe(true);
  expect(Exit.isFailure(decodeExit({ gateway: { ...partial, billing: "byok" } }))).toBe(true);
  expect(
    Exit.isSuccess(decodeExit({ gateway: { ...partial, billing: "byok", logging: "off" } })),
  ).toBe(true);
});

it.effect.prop(
  "a 404 or an answer that is not a Decisions answer from the gateway is a JudgeError saying so",
  [Billing],
  ([billing]) =>
    Effect.gen(function* () {
      const config = judgeThrough(gatewayBlock(billing, "off"));
      const failures = yield* Effect.forEach(
        [answering(404, { error: "not found" }), answering(200, { unexpected: true })],
        (answer) => judgeAsked(config, withToken("OPENAI_API_KEY"), answer),
      );
      Array.forEach(failures, ({ exit }) => {
        expect(Exit.isFailure(exit)).toBe(true);
        const error = Option.flatMap(
          Exit.findErrorOption(exit),
          Option.liftPredicate(Schema.is(JudgeError)),
        );
        expect(
          Option.map(error, (judgeError) =>
            String.includes(GATEWAY_NOT_SERVED)(judgeError.message),
          ),
        ).toEqual(Option.some(true));
      });
    }),
);

it.effect.prop(
  "a billing refusal is reported and not retried, under any billing mode",
  [Billing, Schema.Literals([401, 402, 403])],
  ([billing, status]) =>
    Effect.gen(function* () {
      const { exit, requests } = yield* judgeAsked(
        judgeThrough(gatewayBlock(billing, "off")),
        withToken("OPENAI_API_KEY"),
        answering(status, { error: { message: "billing refused", type: "billing" } }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(Array.length(requests)).toBe(1);
    }),
);

it.effect.prop(
  "TypeSafe through the gateway sends the gateway block's logging header with its token",
  [Logging],
  ([logging]) =>
    Effect.gen(function* () {
      const config = configOf({
        gateway: gatewayBlock("byok", logging),
        judge: { baseUrl: "https://gw.test/typesafe", gatewayTokenEnv: TOKEN_VARIABLE },
      });
      const { requests } = yield* judgeAsked(config, { [TOKEN_VARIABLE]: FAKE_TOKEN }, refuses);
      expect(
        Array.map(requests, (sent) => [
          header(sent, GATEWAY_HEADER),
          header(sent, GATEWAY_LOG_HEADER),
        ]),
      ).toEqual([
        [Option.some(`Bearer ${FAKE_TOKEN}`), Option.some(logging === "on" ? "true" : "false")],
      ]);
    }),
);

it.effect("an openai-compatible planner through a provider-key gateway needs its key", () =>
  Effect.gen(function* () {
    const config = configOf({
      gateway: gatewayBlock("provider-key", "off"),
      planner: {
        baseUrl: "https://gw.test/compat",
        model: "test-model",
        provider: "openai-compatible",
        route: "gateway",
        source: "api",
      },
    });
    const failure = yield* Effect.flip(plannerRequests(config, { [TOKEN_VARIABLE]: FAKE_TOKEN }));
    expect(failure.message).toContain("OPENAI_COMPATIBLE_API_KEY");
  }),
);

it("prd plan names the judge's route, and OpenAI through a gateway is experimental", () => {
  // OpenAI settings left in the config are not the judge's while TypeSafe answers.
  expect(
    judgeLine(
      configOf({
        gateway: gatewayBlock("unified", "off"),
        judge: { openai: { route: "gateway" } },
      }),
    ),
  ).toBe("judge: typesafe jev-1.14.0, direct");
  expect(judgeLine(configOf({}))).toBe("judge: typesafe jev-1.14.0, direct");
  expect(
    judgeLine(configOf({ judge: { baseUrl: "https://gw.test", gatewayTokenEnv: TOKEN_VARIABLE } })),
  ).toBe("judge: typesafe jev-1.14.0, gateway");
  expect(judgeLine(judgeThrough(gatewayBlock("byok", "off")))).toBe(
    "judge: openai gpt-6-luna, gateway (experimental)",
  );
  expect(judgeLine(configOf({ judge: { openai: { route: "direct" }, provider: "openai" } }))).toBe(
    "judge: openai gpt-6-luna, direct",
  );
  expect(UNIFIED_BILLING).toContain("do not use OpenAI credits");
});

it.prop("each attempt reports gateway or unified for a gateway route", [Billing], ([billing]) => {
  expect(plannerRoute(plannerThrough("openai", gatewayBlock(billing, "off")))).toBe(
    billing === "unified" ? "unified" : "gateway",
  );
});
