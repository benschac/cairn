import { Session, Trace } from "@cairn/contract";
import { Duration, Effect, Match, Number, Option, Result, Schema, Stream, String } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

/** The trace file could not be read at all. */
export class TraceNotLoaded extends Schema.TaggedError<TraceNotLoaded>()("TraceNotLoaded", {
  cause: Schema.Defect(),
}) {}

/** The trace file was read but does not match the Trace schema. */
export class TraceNotDecoded extends Schema.TaggedError<TraceNotDecoded>()("TraceNotDecoded", {
  issue: Schema.String,
}) {}

export type TraceError = TraceNotLoaded | TraceNotDecoded;

/** Decode a trace as the server (or the demo build) hands it over. */
export const decodeTrace = (input: unknown) =>
  Schema.decodeUnknownEffect(Trace)(input).pipe(
    Effect.mapError((error) => new TraceNotDecoded({ issue: error.message })),
  );

/** The sentence the viewer shows for a trace that did not arrive. */
export const describeTraceError = (error: TraceError) =>
  Match.valueTags(error, {
    TraceNotDecoded: ({ issue }) => `The trace did not decode: ${issue}`,
    TraceNotLoaded: ({ cause }) => `The demo trace did not load: ${globalThis.String(cause)}`,
  });

/**
 * The demo build loads its trace once and never polls. A polling source for
 * `cairn serve` can sit beside this and feed the same messages.
 */
export const loadDemoTrace: Effect.Effect<Trace, TraceError> = Effect.tryPromise({
  catch: (cause) => new TraceNotLoaded({ cause }),
  try: () => import("./demo-trace.json"),
}).pipe(Effect.flatMap(({ default: json }) => decodeTrace(json)));

/**
 * A built bundle is the demo, which has no server behind it: nothing under `/api` can be fetched.
 * Only `pnpm dev` runs the server beside the viewer until `cairn serve` serves a build of its own.
 */
export const isDemoBuild = (): boolean => import.meta.env.PROD;

/** The status from which a response is an error, and its body the reason. */
const FIRST_ERROR_STATUS = 400;

/** What the pane says when the demo build has no file for a commit's code. */
export const MISSING_PATCH = "This build does not have that commit's code.";

/**
 * The demo site answers a path it has no file for with its HTML page, so a reply of that type is a
 * missing patch. The server's patch routes answer `text/plain`.
 */
const isHtml = (contentType: string | undefined): boolean =>
  Option.exists(Option.fromUndefinedOr(contentType), String.startsWith("text/html"));

/** What a text route answered: its status, its body and whether it said it was HTML. */
interface TextReply {
  readonly html: boolean;
  readonly status: number;
  readonly text: string;
}

const replyFrom = (path: string): Effect.Effect<TextReply, string, HttpClient.HttpClient> =>
  HttpClient.HttpClient.pipe(
    Effect.flatMap((client) => client.get(path)),
    Effect.flatMap((response) =>
      Effect.map(response.text, (text) => ({
        html: isHtml(response.headers["content-type"]),
        status: response.status,
        text,
      })),
    ),
    Effect.mapError((error) => error.message),
  );

/** The body of a reply, or for an error status the body as the reason, else its status. */
const textOf = ({ status, text }: TextReply): Effect.Effect<string, string> =>
  Number.isGreaterThanOrEqualTo(status, FIRST_ERROR_STATUS)
    ? Effect.fail(String.isEmpty(String.trim(text)) ? `HTTP ${status}` : text)
    : Effect.succeed(text);

/**
 * Fetch a patch route's text. A network failure or a `4xx`/`5xx` response fails with a sentence
 * for the pane: the response body, which holds git's message, or its status when the body is empty.
 * An HTML reply is a patch the build does not have.
 */
export const fetchPatch = (path: string): Effect.Effect<string, string> =>
  replyFrom(path).pipe(
    Effect.flatMap((reply) => (reply.html ? Effect.fail(MISSING_PATCH) : textOf(reply))),
    Effect.provide(FetchHttpClient.layer),
  );

/** How often the viewer asks `cairn serve` whether the trace changed. */
export const TRACE_POLL_INTERVAL = "2 seconds";

/** The status that says the trace is the one the viewer already holds. */
const NOT_MODIFIED = 304;

/**
 * Ask `/api/trace` once, with the ETag of the last trace as `If-None-Match`. None for a `304`;
 * some trace and its ETag for a `200`. A failed request, an error status or a body that does
 * not decode fails with the sentence the viewer shows above the last good trace.
 */
export const fetchTrace = (
  maybeEtag: Option.Option<string>,
): Effect.Effect<
  Option.Option<{ readonly trace: Trace; readonly maybeEtag: Option.Option<string> }>,
  string,
  HttpClient.HttpClient
> =>
  HttpClient.HttpClient.pipe(
    Effect.flatMap((client) =>
      client.get("/api/trace", {
        headers: Option.match(maybeEtag, {
          onNone: () => ({}),
          onSome: (etag) => ({ "if-none-match": etag }),
        }),
      }),
    ),
    Effect.mapError((error) => `The trace did not load: ${error.message}`),
    Effect.flatMap((response) =>
      response.status === NOT_MODIFIED
        ? Effect.succeedNone
        : Number.isGreaterThanOrEqualTo(response.status, FIRST_ERROR_STATUS)
          ? Effect.fail(`The trace did not load: HTTP ${response.status}`)
          : response.json.pipe(
              Effect.mapError((error) => `The trace did not load: ${error.message}`),
              Effect.flatMap((json) => decodeTrace(json).pipe(Effect.mapError(describeTraceError))),
              Effect.map((trace) =>
                Option.some({ maybeEtag: Option.fromUndefinedOr(response.headers["etag"]), trace }),
              ),
            ),
    ),
  );

/** None requests a full trace. Some revalidates the last successfully decoded trace. */
type PollStep = readonly [
  nextEtag: Option.Option<string>,
  messages: ReadonlyArray<Result.Result<Trace, string>>,
];

const pollOnce = (etag: Option.Option<string>) =>
  fetchTrace(etag).pipe(
    Effect.match({
      onFailure: (error): PollStep => [Option.none(), [Result.fail(error)]],
      onSuccess: (response): PollStep =>
        Option.match(response, {
          onNone: (): PollStep => [etag, []],
          onSome: ({ maybeEtag, trace }): PollStep => [maybeEtag, [Result.succeed(trace)]],
        }),
    }),
  );

/**
 * What `cairn serve` says about its trace, once now and then every `interval`: a trace that
 * changed, or the error that kept it from arriving. A `304` says nothing. An error forgets the
 * ETag, so the next good answer is a full `200` and clears the error even if the trace is the
 * one the viewer already holds.
 */
export const pollTrace = (
  interval: Duration.Input,
): Stream.Stream<Result.Result<Trace, string>, never, HttpClient.HttpClient> =>
  Stream.tick(interval).pipe(Stream.mapAccumEffect(Option.none<string>, pollOnce));

/**
 * Fetch a session by ID from the sessions route and decode it. A failed fetch fails as
 * `fetchPatch` does, but an HTML reply is no different from any other; a body that is not a
 * `Session` fails with what did not decode.
 */
export const fetchSession = (id: string): Effect.Effect<Session, string> =>
  replyFrom(`/api/sessions/${id}`).pipe(
    Effect.flatMap(textOf),
    Effect.provide(FetchHttpClient.layer),
    Effect.flatMap((text) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Session))(text).pipe(
        Effect.mapError((error) => `The session did not decode: ${error.message}`),
      ),
    ),
  );
