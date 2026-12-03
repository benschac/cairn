import {
  Array,
  Clock,
  Effect,
  Layer,
  Match,
  Number,
  Option,
  Predicate,
  Record,
  Redacted,
  Result,
  Schema,
  pipe,
} from "effect";
import { AiError, DecisionModel } from "effect/ai";
import type { Decision } from "effect/ai";
import { Headers, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import type { HttpClientError } from "effect/http";

/**
 * The OpenAI Decisions API (`spec.judging.openai-decisions`), written from
 * https://developers.openai.com/api/docs/guides/decisions and its API reference
 * (https://developers.openai.com/api/reference/resources/decisions/methods/create) as they read on
 * 2026-12-02. `POST /decisions` takes one `input` and up to 400 named questions and answers each in
 * order. Every shape below is a field of that reference and nothing else: a response that differs is
 * an `AiError` that names the field, not a guess.
 */

/** Where the API lives unless `apiUrl` says otherwise. */
export const OPENAI_API_URL = "https://api.openai.com/v1";

/** The most questions one request may hold. */
export const MAX_QUESTIONS = 400;
const MAX_CHOICES = 255;
const MAX_LEVELS = 10;

const Text = Schema.Struct({ text: Schema.String, type: Schema.Literal("input_text") });
const Json = Schema.Struct({
  data: Schema.Union([Schema.JsonObject, Schema.Array(Schema.JsonObject)]),
  type: Schema.Literal("input_json"),
});

/** A request's `input`: text, or one user message of JSON the questions are asked about. */
const Input = Schema.Union([
  Schema.String,
  Schema.Array(
    Schema.Struct({
      content: Schema.Array(Schema.Union([Text, Json])),
      role: Schema.Literal("user"),
    }),
  ),
]);

const PredicateQuestion = Schema.Struct({
  instructions: Schema.String,
  name: Schema.String,
  type: Schema.Literal("predicate"),
});
const Choice = Schema.Struct({
  choices: Schema.Array(
    Schema.Struct({ description: Schema.optionalKey(Schema.String), value: Schema.String }),
  ),
  instructions: Schema.String,
  name: Schema.String,
  type: Schema.Literal("choice"),
});
const Score = Schema.Struct({
  instructions: Schema.String,
  levels: Schema.Array(
    Schema.Struct({ description: Schema.optionalKey(Schema.String), label: Schema.String }),
  ),
  name: Schema.String,
  type: Schema.Literal("score"),
});
const Question = Schema.Union([PredicateQuestion, Choice, Score]);

/** The body of `POST /decisions`. */
export const DecisionsRequest = Schema.Struct({
  input: Input,
  model: Schema.String,
  questions: Schema.Array(Question),
});

const Name = Schema.NullOr(Schema.String);
const Value = Schema.Union([Schema.String, Schema.Boolean]);
const PredicateAnswer = Schema.Struct({
  name: Name,
  probability: Schema.Finite,
  type: Schema.Literal("predicate"),
});
const ChoiceAnswer = Schema.Struct({
  choice: Value,
  confidence: Schema.Finite,
  name: Name,
  probabilities: Schema.Array(Schema.Struct({ probability: Schema.Finite, value: Value })),
  type: Schema.Literal("choice"),
});
const ScoreAnswer = Schema.Struct({
  confidence: Schema.Finite,
  name: Name,
  probabilities: Schema.Array(
    Schema.Struct({ label: Schema.String, probability: Schema.Finite, value: Schema.Int }),
  ),
  score: Schema.Finite,
  type: Schema.Literal("score"),
});
const RefusalAnswer = Schema.Struct({ name: Name, type: Schema.Literal("refusal") });

/** The `Decision` object `POST /decisions` answers with: one answer per question, in order. */
export const DecisionsResponse = Schema.Struct({
  answers: Schema.Array(Schema.Union([PredicateAnswer, ChoiceAnswer, ScoreAnswer, RefusalAnswer])),
  model: Schema.String,
  usage: Schema.Struct({ input_tokens: Schema.Int, output_tokens: Schema.Int }),
});

const invalidUserInput = (description: string) =>
  AiError.make({
    method: "decide",
    module: "OpenAiDecisions",
    reason: new AiError.InvalidUserInputError({ description }),
  });

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

/** JSON as text; a value that cannot be written is an `InvalidUserInputError`. */
const jsonText = (json: Schema.Json) =>
  encodeJson(json).pipe(Effect.mapError((error) => invalidUserInput(error.message)));

/** A description or instruction as text: a string as it is, anything else as JSON. */
const textOf = (description: Decision.Description | null) =>
  Predicate.isString(description)
    ? Effect.succeed(description)
    : Predicate.isNull(description)
      ? Effect.succeed("")
      : jsonText(description);

/** A description as the entry it adds to its choice or level: nothing when it is `null` or empty. */
const describedBy = (description: Decision.Description | null) =>
  Effect.map(textOf(description), (text) =>
    text === "" ? ({} as const) : ({ description: text } as const),
  );

/**
 * Whether the API can ask a decision: a choice takes 2 to 255 choices and a score 2 to 10 levels.
 * A decision it cannot ask is left out of the request, so the others are still answered, and it
 * has no answer, which `DecisionModel` reports as `Unanswered` with `Missing`.
 */
const askable = (decision: Exclude<Decision.Any, Decision.Locate>) =>
  Match.value(decision).pipe(
    Match.tagsExhaustive({
      Classify: ({ criteria }) =>
        Number.between(Record.size(criteria), { maximum: MAX_CHOICES, minimum: 2 }),
      Probability: () => true,
      Rate: ({ criteria }) =>
        Number.between(Array.length(criteria), { maximum: MAX_LEVELS, minimum: 2 }),
    }),
  );

/**
 * The question a decision asks. A choice is a classify decision, a score is a rate decision and a
 * predicate is a probability decision; the predicate has no field for the two outcomes' criteria, so
 * they are written into its instructions.
 */
const questionOf = (name: string, decision: Exclude<Decision.Any, Decision.Locate>) =>
  Match.value(decision).pipe(
    Match.tagsExhaustive({
      Classify: (classify) =>
        Effect.gen(function* () {
          const labels = Record.toEntries(classify.criteria);
          const choices = yield* Effect.forEach(labels, ([value, description]) =>
            Effect.map(describedBy(description), (described) => ({ value, ...described })),
          );
          return {
            choices,
            instructions: yield* textOf(classify.instructions),
            name,
            type: "choice" as const,
          };
        }),
      Rate: (rate) =>
        Effect.gen(function* () {
          const levels = yield* Effect.forEach(rate.criteria, ({ description, label }) =>
            Effect.map(describedBy(description), (described) => ({ label, ...described })),
          );
          return {
            instructions: yield* textOf(rate.instructions),
            levels,
            name,
            type: "score" as const,
          };
        }),
      Probability: (probability) =>
        Effect.gen(function* () {
          const instructions = yield* textOf(probability.instructions);
          const outcomes = Option.fromUndefinedOr(probability.criteria);
          const whenFalse = yield* textOf(Option.getOrNull(Option.map(outcomes, (o) => o.false)));
          const whenTrue = yield* textOf(Option.getOrNull(Option.map(outcomes, (o) => o.true)));
          return {
            instructions: Option.isNone(outcomes)
              ? instructions
              : `${instructions}\n\nThe condition is false when: ${whenFalse}\nThe condition is true when: ${whenTrue}`,
            name,
            type: "predicate" as const,
          };
        }),
    }),
  );

const isJsonObject = Schema.is(Schema.JsonObject);

/** The most `input_json` takes: 256 KiB of compact JSON, 10,000 values and 32 levels of containers. */
const MAX_JSON_BYTES = 256 * 1024;
const MAX_JSON_VALUES = 10_000;
const MAX_JSON_DEPTH = 32;

/** How many values a JSON value holds, itself included, and how many levels of containers deep. */
const isJsonArray = (json: Schema.Json): json is Schema.JsonArray => Array.isArray(json);
const isJsonContainer = (json: Schema.Json): json is Schema.JsonObject =>
  Predicate.isObject(json) && !isJsonArray(json);

const childrenOf = (json: Schema.Json): ReadonlyArray<Schema.Json> =>
  Match.value(json).pipe(
    Match.when(isJsonArray, (array) => array),
    Match.when(isJsonContainer, (object) => Record.values(object)),
    Match.orElse(() => []),
  );

const shapeOf = (json: Schema.Json): { readonly depth: number; readonly values: number } => {
  const children = childrenOf(json);
  const shapes = Array.map(children, (child) => shapeOf(child));
  return {
    depth:
      (isJsonArray(json) || isJsonContainer(json) ? 1 : 0) +
      Array.reduce(shapes, 0, (deepest, shape) => Number.max(deepest, shape.depth)),
    values: 1 + Array.reduce(shapes, 0, (total, shape) => total + shape.values),
  };
};

/** Whether the API takes `json` as `input_json`; a larger value goes as text. */
const fitsInputJson = (json: Schema.JsonObject, text: string) => {
  const { depth, values } = shapeOf(json);
  return (
    depth <= MAX_JSON_DEPTH &&
    values <= MAX_JSON_VALUES &&
    new TextEncoder().encode(text).byteLength <= MAX_JSON_BYTES
  );
};

/** The `input`: JSON the questions are asked about, or its text when it is not an object or is too large. */
const inputOf = (state: Schema.Json): Effect.Effect<typeof Input.Type, AiError.AiError> =>
  Predicate.isString(state)
    ? Effect.succeed(state)
    : Effect.map(jsonText(state), (text) =>
        isJsonObject(state) && fitsInputJson(state, text)
          ? [{ content: [{ data: state, type: "input_json" as const }], role: "user" as const }]
          : [{ content: [{ text, type: "input_text" as const }], role: "user" as const }],
      );

/** Response headers that are kept out of an error's record of the response. */
const SENSITIVE_HEADERS = [
  "authorization",
  "cookie",
  "proxy-authorization",
  "set-cookie",
  "x-api-key",
];

const retryAfterOf = (headers: Readonly<Record<string, string>>, now: number) =>
  pipe(
    Record.get(headers, "retry-after"),
    Option.flatMap((value) => Result.getSuccess(Headers.parseRetryAfter(value))),
    Option.map((retryAfter) => Headers.retryAfterDelay(retryAfter, now)),
    Option.getOrUndefined,
  );

const ErrorBody = Schema.Struct({
  error: Schema.optionalKey(
    Schema.Struct({
      code: Schema.optionalKey(Schema.NullOr(Schema.String)),
      message: Schema.optionalKey(Schema.String),
      type: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});
const decodeErrorBody = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorBody));

/** A failure before any response. The request, which carries the key, is not kept as the cause. */
const networkError =
  (reason: AiError.NetworkError["reason"]) =>
  (failure: {
    readonly description?: string;
    readonly request: { readonly method: string; readonly url: string };
  }) =>
    Effect.succeed<AiError.AiErrorReason>(
      new AiError.NetworkError({
        description: failure.description,
        method: failure.request.method,
        reason,
        url: failure.request.url,
      }),
    );

/** An HTTP failure as the `AiError` it is. A 429 carries the delay `Retry-After` gives. */
const mapHttpClientError = Effect.fnUntraced(function* (error: HttpClientError.HttpClientError) {
  const source = error.reason;
  const reason = yield* Match.value(source).pipe(
    Match.tag("StatusCodeError", (status) =>
      Effect.gen(function* () {
        const { request, response } = status;
        const body = yield* response.text.pipe(Effect.orElseSucceed(() => status.description));
        const details = Option.flatMap(Option.fromUndefinedOr(body), (text) =>
          Option.flatMapNullishOr(decodeErrorBody(text), (parsed) => parsed.error),
        );
        const http = {
          body,
          response: {
            headers: Headers.redact(response.headers, SENSITIVE_HEADERS),
            status: response.status,
          },
        };
        const description = AiError.buildErrorDescription({
          body,
          errorCode: Option.getOrUndefined(Option.flatMapNullishOr(details, (d) => d.code)),
          errorType: Option.getOrUndefined(Option.flatMapNullishOr(details, (d) => d.type)),
          message: Option.getOrUndefined(Option.flatMapNullishOr(details, (d) => d.message)),
          method: request.method,
          status: response.status,
          url: request.url,
        });
        const now = yield* Clock.currentTimeMillis;
        return response.status === 429
          ? new AiError.RateLimitError({ http, retryAfter: retryAfterOf(response.headers, now) })
          : AiError.reasonFromHttpStatus({ description, http, status: response.status });
      }),
    ),
    Match.tag("DecodeError", "EmptyBodyError", (decode) =>
      Effect.succeed<AiError.AiErrorReason>(
        new AiError.InvalidOutputError({
          description: Option.getOrElse(
            Option.fromUndefinedOr(decode.description),
            () => "Failed to decode the OpenAI response",
          ),
        }),
      ),
    ),
    Match.tag("TransportError", networkError("TransportError")),
    Match.tag("EncodeError", networkError("EncodeError")),
    Match.tag("InvalidUrlError", networkError("InvalidUrlError")),
    Match.exhaustive,
  );
  return yield* AiError.make({ method: "decide", module: "OpenAiDecisions", reason });
});

const decodeResponse = HttpClientResponse.schemaBodyJson(DecisionsResponse);

/** What a judge through Cloudflare AI Gateway says when the gateway did not serve the endpoint. */
export const GATEWAY_NOT_SERVED =
  'The gateway did not serve the Decisions endpoint. Set judge.openai.route to "direct" to call OpenAI directly.';

const gatewayNotServed = AiError.make({
  method: "decide",
  module: "OpenAiDecisions",
  reason: new AiError.InvalidResponseError({ description: GATEWAY_NOT_SERVED }),
});

/** A `404`, or a body that is not JSON: what a gateway that does not serve `/decisions` answers. */
const notServed = (error: HttpClientError.HttpClientError) =>
  Match.value(error.reason).pipe(
    Match.tag("StatusCodeError", ({ response }) => response.status === 404),
    Match.tag("DecodeError", "EmptyBodyError", () => true),
    Match.orElse(() => false),
  );

/** The label of a choice's value: the API's value is a string or a boolean. */
const labelOf = (value: string | boolean) => `${value}`;

/** An answer as the provider-neutral `DecisionModel` takes it; it checks it against the decision. */
const providerAnswerOf = (
  answer: (typeof DecisionsResponse.Type.answers)[number],
): DecisionModel.ProviderAnswer =>
  Match.value(answer).pipe(
    Match.discriminatorsExhaustive("type")({
      choice: (choice) => ({
        _tag: "Classify" as const,
        confidence: choice.confidence,
        label: labelOf(choice.choice),
        probabilities: Record.fromIterableWith(choice.probabilities, ({ probability, value }) => [
          labelOf(value),
          probability,
        ]),
      }),
      predicate: ({ probability }) => ({ _tag: "Probability" as const, probability }),
      refusal: () => ({ _tag: "Refusal" as const }),
      score: (score) => ({
        _tag: "Rate" as const,
        confidence: score.confidence,
        probabilities: Record.fromIterableWith(score.probabilities, ({ label, probability }) => [
          label,
          probability,
        ]),
        rating: score.score,
      }),
    }),
  );

/** What a `DecisionModel` over OpenAI needs to reach it. */
export interface OpenAiDecisionsOptions {
  /** Sent as the bearer token; none through a gateway that holds the key or bills the call itself. */
  readonly apiKey?: Redacted.Redacted | undefined;
  /** Where the API lives; `OPENAI_API_URL` when not set, such as a test's stub or a gateway. */
  readonly apiUrl?: string | undefined;
  /** The pinned decision model, `judge.openai.model`. */
  readonly model: string;
  /**
   * Whether requests go through Cloudflare AI Gateway. A `404`, or a response that does not decode
   * as a Decisions answer, is then `GATEWAY_NOT_SERVED`.
   */
  readonly viaGateway?: boolean | undefined;
}

/**
 * A `DecisionModel` over the OpenAI Decisions API. One `decide` is one request: the state is the
 * `input`, each decision a named question, and each answer in the response is matched to its
 * decision by name. The API does not read images or locate things, so a definition with either
 * fails with an `InvalidUserInputError` before a request is sent. Like TypeSafe's client it does not
 * retry: `Judge` retries a `RateLimitError`.
 */
export const make = Effect.fnUntraced(function* (options: OpenAiDecisionsOptions) {
  const viaGateway = options.viaGateway === true;
  const base = yield* HttpClient.HttpClient;
  const client = base.pipe(
    HttpClient.mapRequest((request) =>
      pipe(
        request,
        HttpClientRequest.prependUrl(
          Option.getOrElse(Option.fromUndefinedOr(options.apiUrl), () => OPENAI_API_URL),
        ),
        (sent) =>
          Option.match(Option.fromUndefinedOr(options.apiKey), {
            onNone: () => sent,
            onSome: (key) => HttpClientRequest.bearerToken(sent, Redacted.value(key)),
          }),
        HttpClientRequest.acceptJson,
      ),
    ),
    HttpClient.filterStatusOk,
  );
  return yield* DecisionModel.make({
    decide: Effect.fnUntraced(function* ({ decisions, state }) {
      const entries = Record.toEntries(decisions);
      if (Array.length(entries) > MAX_QUESTIONS) {
        return yield* invalidUserInput(`OpenAI takes at most ${MAX_QUESTIONS} questions a request`);
      }
      const questions = yield* Effect.forEach(
        Array.filter(entries, ([, decision]) => askable(decision)),
        ([name, decision]) => questionOf(name, decision),
      );
      // The API needs one question at least, so with none to ask there is no request.
      if (!Array.isReadonlyArrayNonEmpty(questions)) {
        return { answers: {}, modelId: options.model, usage: { inputTokens: 0, outputTokens: 0 } };
      }
      const input = yield* inputOf(state);
      const request = yield* HttpClientRequest.post("/decisions").pipe(
        HttpClientRequest.schemaBodyJson(DecisionsRequest)({
          input,
          model: options.model,
          questions,
        }),
        Effect.mapError((error) =>
          AiError.make({
            method: "decide",
            module: "OpenAiDecisions",
            reason: new AiError.InvalidRequestError({ description: error.message }),
          }),
        ),
      );
      const response = yield* client.execute(request).pipe(
        Effect.flatMap(decodeResponse),
        Effect.catchTags({
          HttpClientError: (error) =>
            viaGateway && notServed(error)
              ? Effect.fail(gatewayNotServed)
              : mapHttpClientError(error),
          SchemaError: (error) =>
            Effect.fail(
              viaGateway
                ? gatewayNotServed
                : AiError.make({
                    method: "decide",
                    module: "OpenAiDecisions",
                    reason: AiError.InvalidResponseError.fromSchemaError(error),
                  }),
            ),
        }),
      );
      return {
        answers: Record.fromEntries(
          Array.filterMap(response.answers, (answer) =>
            Option.match(Option.fromNullishOr(answer.name), {
              onNone: () => Result.failVoid,
              onSome: (name) => Result.succeed([name, providerAnswerOf(answer)] as const),
            }),
          ),
        ),
        modelId: response.model,
        usage: {
          inputTokens: response.usage.input_tokens,
          outputTokens: response.usage.output_tokens,
        },
      };
    }),
  });
});

/** `make` as a layer: the `DecisionModel` the Judge asks when `judge.provider` is `openai`. */
export const layer = (options: OpenAiDecisionsOptions) =>
  Layer.effect(DecisionModel.DecisionModel, make(options));
