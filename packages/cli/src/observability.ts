import {
  Array,
  Cause,
  Config,
  Duration,
  Effect,
  Layer,
  Option,
  Record,
  Schema,
  String,
  Struct,
} from "effect";
import { FetchHttpClient } from "effect/http";
import type { HttpClient } from "effect/http";
import { OtlpExporter, OtlpSerialization, OtlpTracer } from "effect/observability";

/** The version `cairn` reports: its own, and the service version of the spans it exports. */
export const CLI_VERSION = "0.0.0";

/**
 * Exporting a run's spans over OpenTelemetry (`spec.planning.telemetry.otlp`). The spans are the
 * ones Effect already makes: each `Effect.fn`, the `LanguageModel` calls of `effect/ai`, and one
 * `Planner.call` span for each model call, which carries that call's numbers as `cairn.*`
 * attributes. No attribute and no event holds prompt or reply text.
 */

/** A header value as the environment gives it: percent-encoded, left as it is when it is not valid. */
const valueOf = (text: string) =>
  Option.getOrElse(Schema.decodeUnknownOption(Schema.StringFromUriComponent)(text), () => text);

/** `key=value` pairs separated by commas, as `OTEL_EXPORTER_OTLP_HEADERS` gives them. */
export const headersOf = (text: string): Record<string, string> =>
  Record.fromEntries(
    Array.getSomes(
      Array.map(String.split(text, ","), (pair) => {
        const parts = String.split(String.trim(pair), "=");
        const key = String.trim(Option.getOrElse(Array.head(parts), () => ""));
        return String.isNonEmpty(key)
          ? Option.some([key, valueOf(String.trim(Array.join(Array.drop(parts, 1), "=")))] as const)
          : Option.none();
      }),
    ),
  );

/** The traces URL of `endpoint`: `/v1/traces` goes on its path, before any query. */
const tracesUrl = (endpoint: string) => {
  const parts = String.split(endpoint, "?");
  const path = String.replace(/\/+$/u, "")(Option.getOrElse(Array.head(parts), () => ""));
  return Array.join(Array.prepend(Array.drop(parts, 1), `${path}/v1/traces`), "?");
};

/** The options of the OTLP tracer for `endpoint`: traces go to `<endpoint>/v1/traces`. */
export const tracerOptions = (endpoint: string, headers: string) => ({
  headers: headersOf(headers),
  resource: { serviceName: "cairn", serviceVersion: CLI_VERSION },
  // The exit of a command waits for the last spans for this long, and no longer: an endpoint that is
  // not answering must not keep `cairn` from ending.
  shutdownTimeout: Duration.seconds(2),
  url: tracesUrl(endpoint),
});

/**
 * What a span may say when it leaves the process: a failed span's error is sent as a status
 * message and an `exception` event, and the error of a model call can quote the model's reply.
 * Both are cut, so no span holds prompt or reply text.
 */
export const redacted = (data: OtlpTracer.TraceData): OtlpTracer.TraceData => ({
  resourceSpans: Array.map(data.resourceSpans, (resource) =>
    Struct.evolve(resource, {
      scopeSpans: (scopes) =>
        Array.map(scopes, (scope) =>
          Struct.evolve(scope, {
            spans: (spans) =>
              Array.map(spans, (span) =>
                Struct.evolve(span, {
                  events: (events) =>
                    Array.map(events, (event) =>
                      event.name === "exception"
                        ? Struct.evolve(event, { attributes: () => [] })
                        : event,
                    ),
                  status: (status) => ({ code: status.code }),
                }),
              ),
          }),
        ),
    }),
  ),
});

/** JSON, with each trace `redacted` before it is serialized. */
const serialization = Layer.effect(
  OtlpSerialization.OtlpSerialization,
  Effect.gen(function* () {
    const json = yield* OtlpSerialization.OtlpSerialization;
    return OtlpSerialization.OtlpSerialization.of({
      logs: json.logs,
      metrics: json.metrics,
      traces: (data) => json.traces(redacted(data)),
    });
  }),
).pipe(Layer.provide(OtlpSerialization.layerJson));

/**
 * The OTLP tracer, when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, over the `HttpClient` it is given;
 * nothing when it is not, so no request is made. The spans are sent in the background: an
 * endpoint that cannot be reached loses spans and never fails the command.
 */
export const otlpLayerOver = Layer.unwrap(
  Effect.gen(function* () {
    const endpoint = yield* Config.String("OTEL_EXPORTER_OTLP_ENDPOINT").pipe(Config.option);
    const headers = yield* Config.String("OTEL_EXPORTER_OTLP_HEADERS").pipe(Config.withDefault(""));
    return Option.match(Option.filter(endpoint, String.isNonEmpty), {
      // An empty flusher: it exports nothing, and sends no request.
      onNone: (): Layer.Layer<OtlpExporter.Flusher, never, HttpClient.HttpClient> =>
        OtlpExporter.layerFlusher,
      onSome: (url): Layer.Layer<OtlpExporter.Flusher, never, HttpClient.HttpClient> =>
        OtlpTracer.layer(tracerOptions(url, headers)).pipe(
          Layer.provide(serialization),
          // A setting of the exporter that does not read, such as OTEL_RESOURCE_ATTRIBUTES, costs
          // the run its trace and nothing else.
          Layer.catchCause((cause) =>
            Layer.effectDiscard(
              Effect.logWarning(`Spans are not exported: ${Cause.pretty(cause)}`),
            ).pipe(Layer.provideMerge(OtlpExporter.layerFlusher)),
          ),
        ),
    });
  }).pipe(Effect.orDie),
);

/** `otlpLayerOver` with `fetch` as its client; `main.ts` provides it around every command. */
export const otlpLayer = otlpLayerOver.pipe(Layer.provide(FetchHttpClient.layer));
