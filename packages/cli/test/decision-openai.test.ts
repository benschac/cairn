import { Config as PrdddConfig, Judgments, TaskId } from "@prddd/contract";
import type { Judgment } from "@prddd/contract";
import { StackJudgingInput } from "@prddd/core/judging/questions";
import type { JudgingInputs } from "@prddd/core/judging/questions";
import { verdictOf } from "@prddd/core/judging/verdicts";
import { expect, it } from "@effect/vitest";
import {
  Array,
  ConfigProvider,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Record,
  Redacted,
  Result,
  Schema,
  String,
  pipe,
  Struct,
} from "effect";
import { Decision, DecisionModel } from "effect/ai";
import { HttpClientResponse } from "effect/http";
import type { HttpClientRequest } from "effect/http";

import { DecisionsRequest, layer } from "../src/decision-openai.ts";
import { Judge, JudgeError } from "../src/judge.ts";
import { judgingSkipped } from "../src/commands/plan.ts";
import { judgingAvailable } from "../src/models.ts";
import answered from "./fixtures/openai-decisions/answers.json" with { type: "json" };
import definitionAnswered from "./fixtures/openai-decisions/definition-answers.json" with { type: "json" };
import rateLimited from "./fixtures/openai-decisions/rate-limited.json" with { type: "json" };
import refused from "./fixtures/openai-decisions/refusal.json" with { type: "json" };
import unexpected from "./fixtures/openai-decisions/unexpected-shape.json" with { type: "json" };
import wrongType from "./fixtures/openai-decisions/wrong-type.json" with { type: "json" };
import { Wire } from "./fixtures/recording-client.ts";

/**
 * Nothing here reads a real key or touches the network. The fixtures in `fixtures/openai-decisions`
 * are responses written from the Decisions API reference (`POST /decisions`, read 2026-12-02), one
 * answer per question name; the stub `HttpClient` answers each request with the ones it asked for,
 * in the order it asked, as the API does.
 */
const API_URL = "https://openai.test/v1";
const MODEL = "gpt-6-luna";

interface Fixture {
  readonly answers: ReadonlyArray<{ readonly name: string }>;
}

const decodeSent = Schema.decodeEffect(Schema.fromJsonString(DecisionsRequest));

/** The Decisions request a request carried in its body. */
const sentBy = (request: HttpClientRequest.HttpClientRequest) =>
  Predicate.isTagged("Uint8Array")(request.body)
    ? decodeSent(new TextDecoder().decode(request.body.body)).pipe(Effect.orDie)
    : Effect.die("the stub saw no request body");

/** What the stub answers instead of `fixture`: a failing status, its headers and its body. */
interface Failure {
  readonly body: unknown;
  readonly headers: Record<string, string>;
  readonly status: number;
}

/** An `HttpClient` that records each request and answers it from `fixture`, or with `failure`. */
const serving = (fixture: Fixture, failure?: Failure) =>
  Wire.client((request) =>
    Effect.gen(function* () {
      const sent = yield* sentBy(request);
      const picked = Array.flatMap(sent.questions, ({ name }) =>
        Array.filter(fixture.answers, (answer) => answer.name === name),
      );
      return HttpClientResponse.fromWeb(
        request,
        Predicate.isUndefined(failure)
          ? Response.json(Struct.assign(fixture, { answers: picked }))
          : Response.json(failure.body, { headers: failure.headers, status: failure.status }),
      );
    }),
  );

const openAi = layer({ apiKey: Redacted.make("test-key"), apiUrl: API_URL, model: MODEL });

/** The `DecisionModel` over the OpenAI layer and a stub that serves `fixture`. */
const deciding = (fixture: Fixture, failure?: Failure) =>
  openAi.pipe(Layer.provideMerge(serving(fixture, failure)));

const configOf = Schema.decodeSync(PrdddConfig);
const defaults = configOf({});
const openaiConfig = configOf({
  judge: {
    openai: { flag: 0.2, minProbability: 0.85, pass: 0.8, route: "direct" },
    provider: "openai",
  },
});

/** A `Judge` over OpenAI and the stub, with `Wire` to read what was sent. */
const judging = (fixture: Fixture, config: PrdddConfig = openaiConfig) =>
  Judge.layerWith(config).pipe(Layer.provideMerge(deciding(fixture)));

const task = {
  id: TaskId.make("t1"),
  input: {
    dependsOn: [],
    files: [],
    others: [],
    prdSections: [],
    specSections: [],
    title: "Task t1",
  },
};

const inputs: JudgingInputs = {
  prdSections: [],
  sections: [],
  stack: {
    feature: StackJudgingInput.fields.feature.make("cairn-mvp"),
    goal: "Judge the plan",
    prdSections: [],
    tasks: [],
  },
  tasks: [task],
};

const none: Judgments = { judgments: [], model: MODEL, version: 1 };

/** The judgment of `question`: task t1 and the stack share no question. */
const judgmentOf = (judgments: ReadonlyArray<Judgment>, question: Judgment["question"]) =>
  Array.findFirst(judgments, (judgment) => judgment.question === question);

const sentCount = Effect.flatMap(Wire, (wire) => Effect.map(wire.seen, Array.length));

it.effect(
  "each answer type maps as the spec says, and each judgment records its provider and model",
  () =>
    Effect.gen(function* () {
      const judge = yield* Judge;
      const result = yield* judge.judge(inputs, none);
      const answerOf = (question: Judgment["question"]) =>
        Option.map(judgmentOf(result.judgments, question), Struct.get("answer"));

      // Bounded choice: a rating of scores, never probabilities of success.
      expect(answerOf("model")).toEqual(
        Option.some({
          confidence: 0.8,
          label: "sonnet",
          probabilities: { haiku: 0.1, opus: 0.1, sonnet: 0.8 },
          scoreKind: "score",
        }),
      );
      // Condition probability.
      expect(answerOf("inScope")).toEqual(Option.some({ probability: 0.75 }));
      // Rubric score, on a scale from 0 to the last level, with the levels it chose from.
      expect(answerOf("size")).toEqual(
        Option.some({
          confidence: 0.8,
          label: "right",
          max: 2,
          min: 0,
          probabilities: { right: 0.8, too_large: 0.1, too_small: 0.1 },
          score: 1,
        }),
      );
      expect(answerOf("reasoning")).toEqual(
        Option.some({
          confidence: 0.7,
          label: "high",
          max: 4,
          min: 0,
          probabilities: { high: 0.7, low: 0, max: 0, medium: 0.1, xhigh: 0.2 },
          score: 2.1,
        }),
      );

      expect(Schema.is(Judgments)(result)).toBe(true);
      expect(result.model).toBe(MODEL);
      expect(
        Array.every(
          result.judgments,
          (judgment) => judgment.provider === "openai" && judgment.model === MODEL,
        ),
      ).toBe(true);
    }).pipe(Effect.provide(judging(answered))),
);

it.effect("verdicts are read against OpenAI's own thresholds, never TypeSafe's", () =>
  Effect.gen(function* () {
    const judge = yield* Judge;
    const { judgments } = yield* judge.judge(inputs, none);
    const verdictFor = (question: Judgment["question"]) =>
      Option.map(judgmentOf(judgments, question), Struct.get("verdict"));

    // 0.75 passes TypeSafe's 0.7 and is between OpenAI's flag 0.2 and pass 0.8.
    expect(verdictOf("inScope", { probability: 0.75 }, defaults.judge).verdict).toBe("pass");
    expect(verdictFor("inScope")).toEqual(Option.some("unsure"));
    // 0.2 is below TypeSafe's flag 0.3 and not below OpenAI's 0.2.
    expect(verdictOf("ordered", { probability: 0.2 }, defaults.judge).verdict).toBe("flag");
    expect(verdictFor("ordered")).toEqual(Option.some("unsure"));
    expect(verdictFor("matches")).toEqual(Option.some("pass"));
    expect(verdictFor("oneFeature")).toEqual(Option.some("pass"));
    // The choice's score 0.8 is under OpenAI's minProbability 0.85, and it is called a score.
    expect(verdictFor("model")).toEqual(Option.some("unsure"));
    const message = Option.map(judgmentOf(judgments, "model"), Struct.get("message"));
    expect(Option.exists(message, String.includes("score 0.8"))).toBe(true);
    expect(Option.exists(message, String.includes("probability"))).toBe(false);
    // A rubric score is not a yes-or-no answer: the draft stands.
    expect(verdictFor("size")).toEqual(Option.some("unsure"));
    expect(verdictFor("reasoning")).toEqual(Option.some("unsure"));
  }).pipe(Effect.provide(judging(answered))),
);

it.effect(
  "an answer type the question does not ask for is Unanswered with Invalid, so it is unsure",
  () =>
    Effect.gen(function* () {
      const judge = yield* Judge;
      const { judgments } = yield* judge.judge(inputs, none);
      const inScope = judgmentOf(judgments, "inScope");
      expect(Option.map(inScope, (judgment) => judgment.answer)).toMatchObject(
        Option.some({ unanswered: "Invalid" }),
      );
      expect(Option.map(inScope, (judgment) => judgment.verdict)).toEqual(Option.some("unsure"));
    }).pipe(Effect.provide(judging(wrongType))),
);

it.effect("a refusal is Unanswered with Refused, and the other answers stand", () =>
  Effect.gen(function* () {
    const judge = yield* Judge;
    const { judgments } = yield* judge.judge(inputs, none);
    expect(
      Option.map(judgmentOf(judgments, "matches"), (judgment) => judgment.answer),
    ).toMatchObject(Option.some({ unanswered: "Refused" }));
    expect(Option.map(judgmentOf(judgments, "inScope"), (judgment) => judgment.answer)).toEqual(
      Option.some({ probability: 0.75 }),
    );
  }).pipe(Effect.provide(judging(refused))),
);

it.effect("an unexpected response shape is a JudgeError that names the field", () =>
  Effect.gen(function* () {
    const judge = yield* Judge;
    const error = yield* Effect.flip(judge.judge(inputs, none));
    expect(Schema.is(JudgeError)(error)).toBe(true);
    expect(error.message).toContain('["probability"]');
    expect(error.message).toContain("task t1");
  }).pipe(Effect.provide(judging(unexpected))),
);

it.effect(
  "judgments the same provider and model gave are kept, and another provider's are not",
  () =>
    Effect.gen(function* () {
      const judge = yield* Judge;
      const first = yield* judge.judge(inputs, none);
      const asked = yield* sentCount;
      yield* judge.judge(inputs, first);
      const afterKept = yield* sentCount;
      expect(afterKept).toBe(asked);
      const fromTypeSafe: Judgments = {
        ...first,
        judgments: Array.map(first.judgments, (judgment) =>
          Struct.assign(judgment, { provider: "typesafe" }),
        ),
      };
      yield* judge.judge(inputs, fromTypeSafe);
      const afterOther = yield* sentCount;
      expect(afterOther).toBe(2 * asked);
    }).pipe(Effect.provide(judging(answered))),
);

const Definition = Decision.make({
  decisions: {
    team: Decision.classify({
      criteria: { billing: "payments", technical: null },
      instructions: "Which team should handle this",
    }),
    tone: Decision.rate({
      criteria: [
        { description: "Polite", label: "calm" },
        { description: "Shouting", label: "angry" },
      ],
      instructions: "How angry is the message",
    }),
    urgent: Decision.probability({
      criteria: { false: "No time pressure", true: "Needs action now" },
      instructions: "The message is time-sensitive",
    }),
  },
  input: Schema.Struct({ text: Schema.String }),
});

it.effect(
  "a decision is one authorised POST to /decisions: a question per decision, the state as input_json",
  () =>
    Effect.gen(function* () {
      const { outcomes } = yield* DecisionModel.decideSettled(Definition, {
        input: { text: "My card was charged twice" },
      });
      const wire = yield* Wire;
      const seen = yield* wire.seen;
      const { request, sent } = yield* Option.match(Array.head(seen), {
        onNone: () => Effect.die("the stub saw no request"),
        onSome: (first) => Effect.map(sentBy(first), (body) => ({ request: first, sent: body })),
      });
      expect(request.url).toBe(`${API_URL}/decisions`);
      expect(request.method).toBe("POST");
      expect(request.headers.authorization).toBe("Bearer test-key");
      expect(sent.model).toBe(MODEL);
      expect(sent.input).toEqual([
        {
          content: [{ data: { text: "My card was charged twice" }, type: "input_json" }],
          role: "user",
        },
      ]);
      expect(sent.questions).toEqual([
        {
          choices: [{ description: "payments", value: "billing" }, { value: "technical" }],
          instructions: "Which team should handle this",
          name: "team",
          type: "choice",
        },
        {
          instructions: "How angry is the message",
          levels: [
            { description: "Polite", label: "calm" },
            { description: "Shouting", label: "angry" },
          ],
          name: "tone",
          type: "score",
        },
        {
          instructions: Array.join(
            [
              "The message is time-sensitive",
              "",
              "The condition is false when: No time pressure",
              "The condition is true when: Needs action now",
            ],
            "\n",
          ),
          name: "urgent",
          type: "predicate",
        },
      ]);
      expect(Result.getSuccess(outcomes.urgent)).toEqual(Option.some({ probability: 0.95 }));
      expect(Option.map(Result.getSuccess(outcomes.team), Struct.get("label"))).toEqual(
        Option.some("billing"),
      );
      expect(Option.map(Result.getSuccess(outcomes.tone), Struct.get("rating"))).toEqual(
        Option.some(0.4),
      );
    }).pipe(Effect.provide(deciding(definitionAnswered))),
);

/** A decision whose `count` labels or levels the API cannot take, beside one it can. */
const crowded = (count: number) =>
  Decision.make({
    decisions: {
      many: Decision.classify({
        criteria: Record.fromIterableWith(
          Array.makeBy(count, (index) => `label${index}`),
          (label) => [label, null],
        ),
        instructions: "Pick one",
      }),
      urgent: Decision.probability({ instructions: "The message is time-sensitive" }),
    },
    input: Schema.String,
  });

it.effect(
  "a decision the API cannot ask is left out and has no answer, and the others are still asked",
  () =>
    Effect.gen(function* () {
      const { outcomes } = yield* DecisionModel.decideSettled(crowded(256), { input: "x" });
      const wire = yield* Wire;
      const seen = yield* wire.seen;
      const names = yield* Effect.forEach(seen, (request) =>
        Effect.map(sentBy(request), ({ questions }) => Array.map(questions, Struct.get("name"))),
      );
      expect(names).toEqual([["urgent"]]);
      expect(Result.getSuccess(outcomes.urgent)).toEqual(Option.some({ probability: 0.95 }));
      expect(Result.getFailure(outcomes.many)).toEqual(
        Option.some(expect.objectContaining({ reason: "Missing" })),
      );
    }).pipe(Effect.provide(deciding(definitionAnswered))),
);

it.effect(
  "a request with no question the API can ask is not sent, and every decision has no answer",
  () =>
    Effect.gen(function* () {
      const only = Decision.make({
        decisions: { many: crowded(256).decisions.many },
        input: Schema.String,
      });
      const { outcomes } = yield* DecisionModel.decideSettled(only, { input: "x" });
      const sent = yield* sentCount;
      expect(sent).toBe(0);
      expect(Result.isFailure(outcomes.many)).toBe(true);
    }).pipe(Effect.provide(deciding(definitionAnswered))),
);

it.effect("a choice of 255 labels is asked, and one of 256 is not", () =>
  Effect.gen(function* () {
    yield* DecisionModel.decideSettled(crowded(255), { input: "x" });
    yield* DecisionModel.decideSettled(crowded(256), { input: "x" });
    const wire = yield* Wire;
    const seen = yield* wire.seen;
    const counts = yield* Effect.forEach(seen, (request) =>
      Effect.map(sentBy(request), ({ questions }) => Array.length(questions)),
    );
    expect(counts).toEqual([2, 1]);
  }).pipe(Effect.provide(deciding(definitionAnswered))),
);

it.effect("a state too large for input_json is sent as input_text", () =>
  Effect.gen(function* () {
    const sizes = [1024, 300 * 1024];
    yield* Effect.forEach(sizes, (size) =>
      DecisionModel.decideSettled(Definition, { input: { text: pipe("x", String.repeat(size)) } }),
    );
    const wire = yield* Wire;
    const seen = yield* wire.seen;
    const types = yield* Effect.forEach(seen, (request) =>
      Effect.map(sentBy(request), ({ input }) =>
        Predicate.isString(input)
          ? "string"
          : Array.flatMap(input, ({ content }) => Array.map(content, Struct.get("type"))),
      ),
    );
    expect(types).toEqual([["input_json"], ["input_text"]]);
  }).pipe(Effect.provide(deciding(definitionAnswered))),
);

it.effect("a 429 is a RateLimitError that carries the delay Retry-After gives", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      DecisionModel.decideSettled(Definition, { input: { text: "now" } }),
    );
    expect(Predicate.isTagged("RateLimitError")(error.reason)).toBe(true);
    expect(Option.map(Option.fromUndefinedOr(error.retryAfter), Duration.toSeconds)).toEqual(
      Option.some(2),
    );
  }).pipe(
    Effect.provide(
      deciding(definitionAnswered, {
        body: rateLimited,
        headers: { "retry-after": "2" },
        status: 429,
      }),
    ),
  ),
);

const environment = (env: Record<string, string>) =>
  ConfigProvider.layer(ConfigProvider.fromEnvRecord(env));

/** Whether the judge of `config` can be built when the environment holds `env`. */
const availableWith = (config: PrdddConfig, env: Record<string, string>) =>
  judgingAvailable(config).pipe(Effect.provide(environment(env)));

it.effect("a missing OPENAI_API_KEY makes judging skip with a message that names it", () =>
  Effect.gen(function* () {
    const missing = yield* availableWith(openaiConfig, {});
    const present = yield* availableWith(openaiConfig, { OPENAI_API_KEY: "test-key" });
    // TypeSafe's key does not stand in for OpenAI's.
    const typesafeKey = yield* availableWith(openaiConfig, { TYPESAFE_API_KEY: "k" });
    expect([missing, present, typesafeKey]).toEqual([false, true, false]);
    expect(judgingSkipped(openaiConfig)).toContain("OPENAI_API_KEY");
    expect(judgingSkipped(defaults)).toContain("TYPESAFE_API_KEY");

    const skipped = yield* Effect.serviceOption(Judge).pipe(
      Effect.provide(Judge.whenConfigured(openaiConfig).pipe(Layer.provide(environment({})))),
    );
    expect(Option.isNone(skipped)).toBe(true);

    const failure = yield* Effect.flip(
      Layer.build(Judge.live(openaiConfig).pipe(Layer.provide(environment({})))).pipe(
        Effect.scoped,
      ),
    );
    expect(Schema.is(JudgeError)(failure)).toBe(true);
    expect(failure.message).toContain("OPENAI_API_KEY");
  }),
);

it.effect("judge.openai.keyEnv names the variable the key is read from", () =>
  Effect.gen(function* () {
    const own = configOf({
      judge: { openai: { keyEnv: "JUDGE_OPENAI_KEY", route: "direct" }, provider: "openai" },
    });
    const fallback = yield* availableWith(own, { OPENAI_API_KEY: "k" });
    const named = yield* availableWith(own, { JUDGE_OPENAI_KEY: "k" });
    expect([fallback, named]).toEqual([false, true]);
    expect(judgingSkipped(own)).toContain("JUDGE_OPENAI_KEY");
  }),
);
