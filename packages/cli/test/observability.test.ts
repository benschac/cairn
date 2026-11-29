import { Config as CairnConfig } from "@prddd/contract";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  ConfigProvider,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Record,
  Ref,
  Result,
  Schema,
  String,
  Tracer,
} from "effect";
import { AiError, LanguageModel } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { HttpClientRequest } from "effect/http";
import { Stream } from "effect";

import {
  CLI_VERSION,
  headersOf,
  otlpLayer,
  otlpLayerOver,
  tracerOptions,
} from "../src/observability.ts";
import { Planner } from "../src/planner.ts";
import { turnsOf } from "./fixtures/scripted-language-model.ts";

const PRD = "PRD-SECRET-LINE: Keep a note and never lose it.";
const REPLY = "REPLY-SECRET-LINE: the spec says to keep notes in a drawer.";

/** The prompts the model was given, one message after another. */
const seen = Ref.makeUnsafe<ReadonlyArray<string>>([]);

/** A model that answers like the claude CLI one: text, then a finish part with usage and `cairn` metadata. */
const model = Layer.effect(
  LanguageModel.LanguageModel,
  LanguageModel.make({
    generateText: (options) =>
      Ref.update(
        seen,
        Array.appendAll(Array.map(turnsOf(options.prompt), ({ text }) => text)),
      ).pipe(
        Effect.as([
          { text: REPLY, type: "text" as const },
          {
            metadata: { cairn: { apiMs: 800, costUsd: 0.25, firstTokenMs: 300, model: "ran" } },
            reason: "stop" as const,
            type: "finish" as const,
            usage: {
              inputTokens: { cacheRead: 5, cacheWrite: 7, total: 14, uncached: 2 },
              outputTokens: { reasoning: 1, total: 9 },
            },
          },
        ]),
      ),
    streamText: () => Stream.empty,
  }),
);

const config = Schema.decodeSync(CairnConfig)({ planner: { model: "big" }, version: 1 });

/** A step of the plan that makes one model call, with spans going to `tracer`. */
const planning = (tracer: Tracer.Tracer) =>
  Planner.use((planner) => planner.spec(PRD)).pipe(
    Effect.withSpan("plan.specStep"),
    Effect.provideService(Tracer.Tracer, tracer),
    Effect.provide(
      Planner.layerWith(config).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(model)),
    ),
  );

const keeping = (spans: Array<Tracer.NativeSpan>) =>
  Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });

/** The names of the spans above `span`, nearest first. */
const ancestorsOf = (span: Tracer.AnySpan): ReadonlyArray<string> =>
  Array.unfold(span, (current) =>
    Option.map(
      Predicate.isTagged(current, "Span") ? current.parent : Option.none<Tracer.AnySpan>(),
      (parent) => [Predicate.isTagged(parent, "Span") ? parent.name : "", parent] as const,
    ),
  );

it.effect(
  "each model call's span is a descendant of its step's span and carries its cairn.* attributes",
  () =>
    Effect.gen(function* () {
      const spans: Array<Tracer.NativeSpan> = [];
      yield* planning(keeping(spans));
      const calls = Array.filter(spans, (span) => span.name === "Planner.call");
      expect(Array.length(calls)).toBe(1);
      const [call] = calls;
      expect(Option.fromUndefinedOr(call).pipe(Option.map(ancestorsOf))).toEqual(
        Option.some(["Planner.spec", "plan.specStep"]),
      );
      expect(
        Array.map(
          [
            "cairn.call",
            "cairn.attempt",
            "cairn.model",
            "cairn.uncached",
            "cairn.cacheRead",
            "cairn.cacheWrite",
            "cairn.output",
            "cairn.reasoning",
            "cairn.costUsd",
            "cairn.apiSeconds",
            "cairn.firstTokenSeconds",
          ],
          (key) => call?.attributes.get(key),
        ),
      ).toEqual(["spec", 1, "big", 2, 5, 7, 9, 1, 0.25, 0.8, 0.3]);
    }),
);

it.effect("no attribute of any span and no event holds a line of a prompt or a reply", () =>
  Effect.gen(function* () {
    const spans: Array<Tracer.NativeSpan> = [];
    yield* planning(keeping(spans));
    const exported = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
      Array.map(spans, (span) => [
        span.name,
        Array.fromIterable(span.attributes),
        Array.map(span.events, ([name, , attributes]) => [name, attributes]),
      ]),
    );
    const sent = yield* Ref.get(seen);
    expect(Array.length(sent)).toBeGreaterThan(0);
    expect(String.includes("PRD-SECRET-LINE")(exported)).toBe(false);
    expect(String.includes("REPLY-SECRET-LINE")(exported)).toBe(false);
    // A line of the prompt the model was given: long enough to be a sentence, never in a span.
    const lines = Array.filter(
      String.split(Array.join(sent, "\n"), "\n"),
      (line) => String.length(line) > 40,
    );
    expect(Array.length(lines)).toBeGreaterThan(0);
    expect(Array.some(lines, (line) => String.includes(line)(exported))).toBe(false);
  }),
);

it.prop(
  "OTEL_EXPORTER_OTLP_HEADERS is comma-separated key=value pairs",
  [
    Schema.Record(
      Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9-]{0,8}$/u)),
      Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._~+/-]{0,12}$/u)),
    ),
  ],
  ([headers]) => {
    const text = Array.join(
      Array.map(Record.toEntries(headers), ([key, value]) => `${key}=${value}`),
      ",",
    );
    expect(headersOf(text)).toEqual(headers);
  },
);

it("a header value is percent-decoded, and the traces path goes before a query", () => {
  expect(headersOf("Authorization=Bearer%20abc,bad=%E0%A4%A")).toEqual({
    Authorization: "Bearer abc",
    bad: "%E0%A4%A",
  });
  expect(tracerOptions("https://collector.test/otlp?tenant=abc", "").url).toBe(
    "https://collector.test/otlp/v1/traces?tenant=abc",
  );
});

it("a=1,b=2 are the two headers, and the traces go to <endpoint>/v1/traces as the cairn service", () => {
  expect(tracerOptions("http://localhost:4318/", "a=1,b=2")).toEqual({
    headers: { a: "1", b: "2" },
    resource: { serviceName: "cairn", serviceVersion: CLI_VERSION },
    shutdownTimeout: Duration.seconds(2),
    url: "http://localhost:4318/v1/traces",
  });
  expect(headersOf("")).toEqual({});
  expect(headersOf("token=a=b, x = y ")).toEqual({ token: "a=b", x: "y" });
});

/** An `HttpClient` that answers every request and keeps it. */
const recording = Effect.gen(function* () {
  const requests = yield* Ref.make<ReadonlyArray<HttpClientRequest.HttpClientRequest>>([]);
  const client = HttpClient.make((request) =>
    Ref.update(requests, Array.append(request)).pipe(
      Effect.as(HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }))),
    ),
  );
  return { client, requests };
});

const environment = (variables: Readonly<Record<string, string>>) =>
  ConfigProvider.layer(ConfigProvider.fromEnvRecord(variables));

const bodyText = (request: HttpClientRequest.HttpClientRequest) =>
  Predicate.isTagged(request.body, "Uint8Array") ? new TextDecoder().decode(request.body.body) : "";

it.effect(
  "with an endpoint set, spans go to it with the headers, as the cairn service, and no prompt text",
  () =>
    Effect.gen(function* () {
      const { client, requests } = yield* recording;
      yield* Effect.gen(function* () {
        const tracer = yield* Effect.tracer;
        yield* planning(tracer);
      }).pipe(
        Effect.provide(
          otlpLayerOver.pipe(
            Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
            Layer.provide(
              environment({
                OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.test:4318",
                OTEL_EXPORTER_OTLP_HEADERS: "a=1,b=2",
              }),
            ),
          ),
        ),
      );
      const sent = yield* Ref.get(requests);
      expect(Array.length(sent)).toBeGreaterThan(0);
      const [first] = sent;
      expect(first?.url).toBe("http://collector.test:4318/v1/traces");
      expect([first?.headers.a, first?.headers.b]).toEqual(["1", "2"]);
      const text = Array.join(Array.map(sent, bodyText), "\n");
      expect(String.includes('"cairn"')(text)).toBe(true);
      expect(String.includes("cairn.costUsd")(text)).toBe(true);
      expect(String.includes("PRD-SECRET-LINE")(text)).toBe(false);
      expect(String.includes("REPLY-SECRET-LINE")(text)).toBe(false);
    }),
);

it.effect("with no endpoint, otlpLayer adds no tracer and makes no request", () =>
  Effect.gen(function* () {
    const { client, requests } = yield* recording;
    const plain = yield* Effect.tracer;
    const configured = yield* Effect.tracer.pipe(
      Effect.provide(
        otlpLayerOver.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
          Layer.provide(environment({})),
        ),
      ),
    );
    yield* Effect.void.pipe(
      Effect.withSpan("quiet"),
      Effect.provideService(Tracer.Tracer, configured),
    );
    const sent = yield* Ref.get(requests);
    expect(Array.length(sent)).toBe(0);
    expect(configured).toBe(plain);
  }),
);

it.live("an endpoint that cannot be reached does not fail the command", () =>
  Effect.gen(function* () {
    const result = yield* Effect.gen(function* () {
      const tracer = yield* Effect.tracer;
      return yield* planning(tracer);
    }).pipe(
      Effect.provide(
        otlpLayer.pipe(
          Layer.provide(environment({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1" })),
        ),
      ),
      Effect.result,
    );
    expect(Result.isSuccess(result)).toBe(true);
  }),
);

const SENTINEL = "SENTINEL-OF-A-FAILED-REPLY";

/** A model whose call fails with an error that quotes the reply, as the CLI model's does for stdout it cannot read. */
const quoting = Layer.effect(
  LanguageModel.LanguageModel,
  LanguageModel.make({
    generateText: () =>
      Effect.fail(
        AiError.make({
          method: "generateText",
          module: "ScriptedLanguageModel",
          reason: new AiError.InvalidResponseError({
            description: `claude did not print a JSON result: ${SENTINEL}`,
          }),
        }),
      ),
    streamText: () => Stream.empty,
  }),
);

it.effect("a failed call exports no part of the error it failed with", () =>
  Effect.gen(function* () {
    const { client, requests } = yield* recording;
    yield* Effect.gen(function* () {
      const failure = yield* Effect.flip(
        Planner.use((planner) => planner.spec(PRD)).pipe(
          Effect.withSpan("plan.specStep"),
          Effect.provide(
            Planner.layerWith(config).pipe(
              Layer.provide(NodeServices.layer),
              Layer.provideMerge(quoting),
            ),
          ),
        ),
      );
      expect(failure.reason).toContain(SENTINEL);
    }).pipe(
      Effect.provide(
        otlpLayerOver.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
          Layer.provide(environment({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.test:4318" })),
        ),
      ),
    );
    const sent = yield* Ref.get(requests);
    const text = Array.join(Array.map(sent, bodyText), "\n");
    expect(String.includes("Planner.call")(text)).toBe(true);
    expect(String.includes(SENTINEL)(text)).toBe(false);
  }),
);

it.effect("a model call interrupted in flight still carries its cairn.* attributes", () =>
  Effect.gen(function* () {
    const spans: Array<Tracer.NativeSpan> = [];
    const started = yield* Deferred.make<void>();
    const hanging = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
        streamText: () => Stream.empty,
      }),
    );
    const fiber = yield* Planner.use((planner) => planner.spec(PRD)).pipe(
      Effect.withSpan("plan.specStep"),
      Effect.provideService(Tracer.Tracer, keeping(spans)),
      Effect.provide(
        Planner.layerWith(config).pipe(
          Layer.provide(NodeServices.layer),
          Layer.provideMerge(hanging),
        ),
      ),
      Effect.forkChild,
    );
    yield* Deferred.await(started);
    yield* Fiber.interrupt(fiber);
    const call = Array.findFirst(spans, (span) => span.name === "Planner.call");
    expect(
      Option.map(call, (span) => [
        span.attributes.get("cairn.call"),
        span.attributes.get("cairn.outcome"),
      ]),
    ).toEqual(Option.some(["spec", "failed"]));
  }),
);

it.effect("an exporter setting that cannot be read costs the trace, not the command", () =>
  Effect.gen(function* () {
    const { client, requests } = yield* recording;
    const tracer = yield* Effect.tracer.pipe(
      Effect.provide(
        otlpLayerOver.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
          Layer.provide(
            environment({
              OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.test:4318",
              OTEL_RESOURCE_ATTRIBUTES: "team=100%",
            }),
          ),
        ),
      ),
    );
    const plain = yield* Effect.tracer;
    const sent = yield* Ref.get(requests);
    expect(tracer).toBe(plain);
    expect(Array.length(sent)).toBe(0);
  }),
);
