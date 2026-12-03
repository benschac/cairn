import { createHash } from "node:crypto";

import { JudgmentQuestion, JudgmentTarget, Sha256Hex } from "@prddd/contract";
import type { Config, Judgment, Judgments, ScoreAnswer } from "@prddd/contract";
import {
  catalogTaskQuestions,
  TaskJudgingInput,
  prdSectionQuestions,
  sectionQuestions,
  stackQuestions,
  taskQuestionsFor,
} from "@prddd/core/judging/questions";
import { eligibleOf } from "@prddd/core/catalog";
import { activeJudge, policyOf, verdictOf } from "@prddd/core/judging/verdicts";
import type { JudgingInputs } from "@prddd/core/judging/questions";
import type { Answer } from "@prddd/core/judging/verdicts";
import {
  Array,
  Context,
  DateTime,
  Duration,
  Effect,
  Exit,
  Function,
  Layer,
  Option,
  Order,
  Predicate,
  Record,
  Ref,
  Result,
  Schedule,
  Schema,
  Tuple,
} from "effect";
import { AiError, Decision, DecisionModel } from "effect/ai";

import { judgingAvailable, liveDecisionModel } from "./models.ts";
import { RunLog } from "./run-log.ts";

/**
 * Judging failed. With a `target`, the decision model failed on that target's request; without
 * one, the model could not be built, such as when `TYPESAFE_API_KEY` is missing and `judge.gatewayTokenEnv` is not set.
 */
export class JudgeError extends Schema.TaggedError<JudgeError, { readonly brand: unique symbol }>()(
  "JudgeError",
  {
    reason: Schema.String,
    target: Schema.optionalKey(JudgmentTarget),
  },
) {
  override get message() {
    return Option.match(Option.fromUndefinedOr(this.target), {
      onNone: () => this.reason,
      onSome: (target) => `Judging ${nameOf(target)} failed: ${this.reason}`,
    });
  }
}

/** How a target is named in a message; also the key that matches a previous judgment to it. */
export const nameOf: (target: JudgmentTarget) => string = JudgmentTarget.match({
  draft: ({ title }) => `draft "${title}"`,
  file: ({ path }) => `file ${path}`,
  prd: ({ id }) => `PRD section ${id}`,
  section: ({ id }) => `section ${id}`,
  stack: () => "the stack",
  task: ({ id }) => `task ${id}`,
});

/** The most times a rate-limited request is sent again. */
const RATE_LIMIT_RETRIES = 3;

/** The wait before a retry when the provider's rate-limit error gives no delay. */
const DEFAULT_RETRY_DELAY = Duration.seconds(1);

/** How many requests are in flight at once. */
const CONCURRENT_REQUESTS = 4;

const isRateLimit = (error: AiError.AiError) => Predicate.isTagged(error.reason, "RateLimitError");

/** Waits the delay the provider gives, or `DEFAULT_RETRY_DELAY` when it gives none. */
const providerDelay = Schedule.identity<AiError.AiError>().pipe(
  Schedule.modifyDelay(({ input }) =>
    Effect.succeed(
      Option.getOrElse(Option.fromUndefinedOr(input.retryAfter), () => DEFAULT_RETRY_DELAY),
    ),
  ),
);

const isQuestion = Schema.is(JudgmentQuestion);

/** What a decision settled to: an answer, or why it has none. */
type Outcome = Result.Result<
  | Decision.ClassifyAnswer<string>
  | Decision.LocateAnswer
  | Decision.ProbabilityAnswer
  | Decision.RateAnswer<string>,
  Decision.Unanswered
>;

/**
 * A decision outcome as `judgments.json` stores it (`spec.judging.openai-decisions`). A probability
 * is a `ProbabilityAnswer`. A classify answer takes a rating's shape, and its numbers are TypeSafe's
 * `"probability"` values or OpenAI's `"score"` values, which are never read as probabilities of
 * success. A rate answer is TypeSafe's rating the same way, and OpenAI's rubric score, a
 * `ScoreAnswer` on a scale from 0 to the last level. An answer of any other kind is `Invalid`.
 */
/** The level a rubric answer gives the most probability to, when it has levels. */
const topLevel = (probabilities: Readonly<Record<string, number>>): Option.Option<string> =>
  Function.pipe(
    Array.sortWith(
      Record.toEntries(probabilities),
      ([, probability]) => probability,
      Order.flip(Order.Number),
    ),
    Array.head,
    Option.map(([label]) => label),
  );

/** OpenAI's rubric answer as a `ScoreAnswer`: the score on its scale, and the levels it chose from. */
const scoreOf = (answer: Decision.RateAnswer<string>): ScoreAnswer => ({
  ...(Predicate.isUndefined(answer.confidence) ? {} : { confidence: answer.confidence }),
  ...Option.match(topLevel(answer.probabilities), {
    onNone: () => ({}),
    onSome: (label) => ({ label, probabilities: answer.probabilities }),
  }),
  max: Record.size(answer.probabilities) - 1,
  min: 0,
  score: answer.rating,
});

const answerOf = (outcome: Outcome, provider: Config["judge"]["provider"]): Answer =>
  Result.match(outcome, {
    onFailure: ({ description, reason }) => ({
      description: reason === "NoDistribution" ? `NoDistribution: ${description}` : description,
      unanswered: reason === "NoDistribution" ? "Invalid" : reason,
    }),
    onSuccess: (answer) =>
      Predicate.hasProperty(answer, "probability")
        ? { probability: answer.probability }
        : Predicate.hasProperty(answer, "rating") && provider === "openai"
          ? scoreOf(answer)
          : Predicate.hasProperty(answer, "label")
            ? {
                ...(Predicate.isUndefined(answer.confidence)
                  ? {}
                  : { confidence: answer.confidence }),
                label: answer.label,
                probabilities: answer.probabilities,
                scoreKind: provider === "openai" ? ("score" as const) : ("probability" as const),
              }
            : {
                description: "a locate answer, which no judging question asks for",
                unanswered: "Invalid",
              },
  });

/**
 * What a request came back with: each question's outcome, the tokens the provider reported, and
 * its response metadata, which may carry a reported cost.
 */
export interface Reply {
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly outcomes: ReadonlyArray<readonly [JudgmentQuestion, Outcome]>;
  readonly usage: {
    readonly inputTokens?: number | undefined;
    readonly outputTokens?: number | undefined;
  };
}

/**
 * One target's request: its hash, the JSON the hash is of, the questions it asks, and the call that
 * answers them.
 */
export interface Request {
  readonly ask: Effect.Effect<Reply, AiError.AiError, DecisionModel.DecisionModel>;
  readonly hash: Sha256Hex;
  /** The input as it is sent, encoded as JSON: what `hash` is the SHA-256 of. */
  readonly json: string;
  readonly questions: ReadonlyArray<JudgmentQuestion>;
  readonly target: JudgmentTarget;
}

type Models = Config["judge"]["models"];
type Categories = Config["categories"];

/** `judge.models` as a task's hash covers it: `[name, description]` pairs, sorted by name. */
const CatalogJson = Schema.Array(Schema.Tuple([Schema.String, Schema.String]));

/**
 * What a task's hash is taken over: its input and the catalogs its `model` and `category`
 * questions read.
 */
const TaskHashJson = Schema.fromJsonString(
  Schema.Struct({ categories: CatalogJson, input: TaskJudgingInput, models: CatalogJson }),
);

const catalogOf = (models: Models) =>
  Array.sortWith(Record.toEntries(models), Tuple.get(0), Order.String);

/** `config.categories` as a record of name to description, for the `category` question. */
const categoryRecordOf = (categories: Categories): Models =>
  Record.fromEntries(
    Array.map(categories, ({ description, name }) => [name, description] as const),
  );

/** Which questions a call asks of each target: the ones `asks` holds true, every one by default. */
export interface JudgeOptions {
  readonly asks?: Predicate.Predicate<JudgmentQuestion>;
}

/**
 * The request for one target, whose hash is the SHA-256, in hex, of `json`. `json` is encoded by
 * schemas, so a field they leave out does not change the hash, and neither does `asks`. The
 * request asks only the questions `asks` keeps; with none it asks nothing.
 */
/** The kinds of decision the judging definitions ask; none locates. */
type Asked = Decision.Classify<string> | Decision.Probability | Decision.Rate<string>;

const requestOf = <S extends Schema.Codec<unknown, unknown>, D extends Record<string, Asked>>(
  target: JudgmentTarget,
  definition: Decision.Definition<S, D>,
  input: S["Type"],
  json: Effect.Effect<string, Schema.SchemaError>,
  asks: Predicate.Predicate<JudgmentQuestion>,
) => {
  const keeps = (key: string): key is JudgmentQuestion => isQuestion(key) && asks(key);
  const questions = Array.filter(Record.keys(definition.decisions), keeps);
  // `Decision.make` throws on no decisions, so a target left with none asks nothing.
  const asked = (narrowed: Decision.Definition<S, Record<string, Asked>>) =>
    DecisionModel.decideSettled(narrowed, { input }).pipe(
      Effect.map(({ metadata, outcomes, usage }): Reply => ({
        metadata,
        outcomes: Array.filterMap(Record.toEntries(outcomes), ([question, outcome]) =>
          isQuestion(question) ? Result.succeed([question, outcome] as const) : Result.failVoid,
        ),
        usage,
      })),
    );
  const ask = Array.isReadonlyArrayEmpty(questions)
    ? Effect.succeed<Reply>({ metadata: {}, outcomes: [], usage: {} })
    : asked(
        Array.length(questions) === Record.size(definition.decisions)
          ? definition
          : Decision.make({
              decisions: Record.filter(definition.decisions, (_, key) => keeps(key)),
              input: definition.input,
            }),
      );
  return json.pipe(
    Effect.mapError((error) => new JudgeError({ reason: error.message, target })),
    Effect.map((encodedJson): Request => ({
      ask,
      hash: Sha256Hex.make(createHash("sha256").update(encodedJson).digest("hex")),
      json: encodedJson,
      questions,
      target,
    })),
  );
};

/** The JSON of `input` as `schema` encodes it. */
const encoded = <S extends Schema.Codec<unknown, unknown>>(schema: S, input: S["Type"]) =>
  Schema.encodeEffect(Schema.fromJsonString(schema))(input);

/**
 * One request per spec section, then per task, then per PRD section, then the stack, then per
 * file, each asking what `asks` keeps.
 */
export const requestsOf = (
  inputs: JudgingInputs,
  models: Models,
  categories: Categories,
  asks: Predicate.Predicate<JudgmentQuestion> = Function.constTrue,
  routing?: Config["routing"],
) => {
  const explicit = routing !== undefined && Array.isReadonlyArrayNonEmpty(routing.catalog.models);
  const descriptions = explicit
    ? Record.fromIterableWith(
        eligibleOf(routing.catalog, routing.access, routing.harnesses),
        (model) => [
          model.name,
          `${model.description}. Supported reasoning: ${Array.join(model.reasoning, ", ")}`,
        ],
      )
    : models;
  const categoryRecord = categoryRecordOf(categories);
  const tasks = explicit
    ? catalogTaskQuestions(descriptions, categoryRecord)
    : taskQuestionsFor(models, categoryRecord);
  const catalog = catalogOf(descriptions);
  const categoryCatalog = catalogOf(categoryRecord);
  return Effect.all(
    Array.flatten([
      Array.map(inputs.sections, ({ id, input }) =>
        requestOf(
          { id, kind: "section" },
          sectionQuestions,
          input,
          encoded(sectionQuestions.input, input),
          asks,
        ),
      ),
      Array.map(inputs.tasks, ({ id, input }) =>
        requestOf(
          { id, kind: "task" },
          tasks,
          input,
          Schema.encodeEffect(TaskHashJson)({
            categories: categoryCatalog,
            input,
            models: catalog,
          }),
          asks,
        ),
      ),
      Array.map(inputs.prdSections, ({ id, input }) =>
        requestOf(
          { id, kind: "prd" },
          prdSectionQuestions,
          input,
          encoded(prdSectionQuestions.input, input),
          asks,
        ),
      ),
      [
        requestOf(
          { kind: "stack" },
          stackQuestions,
          inputs.stack,
          encoded(stackQuestions.input, inputs.stack),
          asks,
        ),
      ],
    ]),
  );
};

/**
 * The `inputHash` the judge gives each target of `inputs` under `judge.models` and
 * `categories`, in the order
 * `inputsOf` gives the targets. A judgment whose `inputHash` differs from its target's here is
 * stale: the judge would ask that target again.
 *
 * - A spec section's, a PRD section's or the stack's hash is the SHA-256, in hex, of its input
 *   encoded as JSON by its definition's input schema (`SectionJudgingInput`,
 *   `PrdSectionJudgingInput`, `StackJudgingInput`).
 * - A task's hash is the SHA-256, in hex, of
 *   `{"categories": [[name, description], ...], "input": ..., "models": [[name, description], ...]}`
 *   encoded as JSON: its `TaskJudgingInput` and every entry of `config.categories` and of
 *   `judge.models`, each sorted by name. The descriptions are the `category` and `model`
 *   questions' criteria, so any change to either, a description alone included, makes every task
 *   be asked again. A catalog is covered even when it names fewer than two entries and its
 *   question is not asked.
 */
export const inputHashesOf = (
  inputs: JudgingInputs,
  config: {
    readonly categories: Categories;
    readonly routing?: Config["routing"];
    readonly judge: Pick<Config["judge"], "models">;
  },
): Effect.Effect<
  ReadonlyArray<{ readonly hash: Sha256Hex; readonly target: JudgmentTarget }>,
  JudgeError
> =>
  Effect.map(
    requestsOf(inputs, config.judge.models, config.categories, undefined, config.routing),
    Array.map(({ hash, target }) => ({ hash, target })),
  );

/**
 * A request's outcomes as new judgments: round 1, action `none`, verdicts from `verdictOf` against
 * the thresholds of the provider that answered, and that provider and its pinned model recorded.
 */
export const judgmentsOf = (
  request: Request,
  outcomes: Reply["outcomes"],
  judge: Config["judge"],
) =>
  Effect.map(DateTime.now, (at) => {
    const active = activeJudge(judge);
    return Array.map(outcomes, ([question, outcome]): Judgment => {
      const answer = answerOf(outcome, judge.provider);
      const { message, verdict } = verdictOf(question, answer, active);
      return {
        action: "none",
        answer,
        at,
        inputHash: request.hash,
        message,
        model: active.model,
        provider: judge.provider,
        question,
        round: 1,
        target: request.target,
        verdict,
      };
    });
  });

/** One input of `Judge.ask`: what to ask about, and the label that names it in an error. */
export interface AskInput<A> {
  readonly input: A;
  readonly label: string;
}

/** The service: judges every target of `inputs`, keeping what `previous` already answered. */
export class Judge extends Context.Service<
  Judge,
  {
    readonly judge: (
      inputs: JudgingInputs,
      previous: Judgments,
      options?: JudgeOptions,
    ) => Effect.Effect<Judgments, JudgeError>;
    readonly ask: <S extends Schema.Codec<unknown, unknown>, D extends Record<string, Asked>>(
      definition: Decision.Definition<S, D>,
      inputs: ReadonlyArray<AskInput<S["Type"]>>,
    ) => Effect.Effect<ReadonlyArray<Decision.Outcomes<D>>, JudgeError>;
  }
>()("@prddd/cli/Judge") {
  /**
   * Judges with whichever `DecisionModel` the environment provides (`spec.judging.judge-service`).
   *
   * - Each target is hashed as `inputHashesOf` says; a task's hash covers `judge.models` and
   *   `config.categories` too.
   *   When `previous` was answered by `judge.model` and holds a judgment with the target's hash
   *   for every question the target asks, those judgments are kept and the target is not asked.
   *   Only the questions it asks now are kept.
   * - The rest go to `decideSettled`, one request per target with all its questions, four at a
   *   time. With `options.asks`, a target is asked, and kept, only the questions it holds true;
   *   a target left with none is not asked. A task's `model` question is left out when `judge.models` names fewer than two, and its
   *   `category` question when `config.categories` does.
   * - A rate-limit error is retried up to three times, each after the delay the provider gives.
   *   Any other `AiError`, or a fourth rate limit, is a `JudgeError` naming the target.
   * - `ask` is the other entry point (`spec.judging.asking-during-planning`): one definition, many
   *   labelled inputs, each input's `Decision.Outcomes` back in input order, four requests at a
   *   time, with the same rate-limit retries. Any other `AiError` is a `JudgeError` whose reason
   *   names the input's label. It writes no judgments.
   * - A new judgment is round 1 with action `none`; its verdict and message are `verdictOf`'s,
   *   with no task to compare a `model` or `reasoning` answer with.
   */
  static readonly layerWith = (
    config: Pick<Config, "categories" | "judge"> & Partial<Pick<Config, "routing">>,
  ) =>
    Layer.effect(
      Judge,
      Effect.gen(function* () {
        const decisionModel = yield* DecisionModel.DecisionModel;

        /**
         * Runs a `DecisionModel` request with its rate-limit retries, and records a `call` entry
         * for each try (`spec.planning.telemetry.breakdown`): the gateway reports no tokens or cost
         * to prddd, so those are left out.
         */
        const retried = <A, R>(target: string, call: Effect.Effect<A, AiError.AiError, R>) =>
          Effect.gen(function* () {
            const tries = yield* Ref.make(0);
            const attempt = Effect.gen(function* () {
              const number = yield* Ref.updateAndGet(tries, (count) => count + 1);
              const seq = yield* RunLog.next;
              const startedAt = yield* DateTime.now;
              const entry = {
                attempt: number,
                call: "judge",
                kind: "call",
                model: activeJudge(config.judge).model,
                seq,
                startedAt,
                target,
              } as const;
              // One finalizer sees every way a request can end: an answer, an `AiError`, a defect
              // or an interrupt, and the retry policy still sees the original exit.
              return yield* call.pipe(
                Effect.onExit((exit) =>
                  Effect.flatMap(DateTime.now, (ended) =>
                    RunLog.record({
                      ...entry,
                      outcome: Exit.isSuccess(exit) ? "ok" : "failed",
                      seconds: Duration.toSeconds(DateTime.distance(startedAt, ended)),
                    }),
                  ),
                ),
              );
            });
            return yield* attempt.pipe(
              Effect.retry({
                schedule: providerDelay,
                times: RATE_LIMIT_RETRIES,
                while: isRateLimit,
              }),
              Effect.provideService(DecisionModel.DecisionModel, decisionModel),
            );
          });

        const asked = (request: Request) =>
          retried(nameOf(request.target), request.ask).pipe(
            Effect.mapError(
              (error) => new JudgeError({ reason: error.message, target: request.target }),
            ),
            Effect.flatMap(({ outcomes }) => judgmentsOf(request, outcomes, config.judge)),
          );

        const judge = Effect.fn("Judge.judge")(function* (
          inputs: JudgingInputs,
          previous: Judgments,
          { asks = Function.constTrue }: JudgeOptions = {},
        ) {
          const { model } = activeJudge(config.judge);
          // A judgment is kept only when the provider and the model that gave it are the ones now
          // asked. One written before each recorded its own was its file's, and a file with no
          // provider was TypeSafe's.
          const filed = Option.getOrElse(
            Option.fromUndefinedOr(previous.provider),
            () => "typesafe",
          );
          const reusable =
            previous.model === model
              ? Array.filter(
                  previous.judgments,
                  (judgment) =>
                    Option.getOrElse(Option.fromUndefinedOr(judgment.provider), () => filed) ===
                      config.judge.provider &&
                    Option.getOrElse(Option.fromUndefinedOr(judgment.model), () => model) === model,
                )
              : [];
          const requests = yield* requestsOf(
            inputs,
            config.judge.models,
            config.categories,
            asks,
            config.routing,
          );
          const judgments = yield* Effect.forEach(
            requests,
            (request) => {
              const kept = Array.filter(
                reusable,
                (judgment) =>
                  judgment.inputHash === request.hash &&
                  nameOf(judgment.target) === nameOf(request.target) &&
                  Array.contains(request.questions, judgment.question),
              );
              const covered = Array.every(request.questions, (question) =>
                Array.some(kept, (judgment) => judgment.question === question),
              );
              return covered ? Effect.succeed(kept) : asked(request);
            },
            { concurrency: CONCURRENT_REQUESTS },
          );
          return {
            ...(config.routing !== undefined &&
            Array.isReadonlyArrayNonEmpty(config.routing.catalog.models)
              ? {
                  provider: config.judge.provider,
                  policy: policyOf(config.routing.prefer),
                  catalogVersion: config.routing.catalog.version,
                }
              : {}),
            judgments: Array.flatten(judgments),
            model,
            version: 1,
          } satisfies Judgments;
        });

        const ask = Effect.fn("Judge.ask")(function* <
          S extends Schema.Codec<unknown, unknown>,
          D extends Record<string, Asked>,
        >(definition: Decision.Definition<S, D>, inputs: ReadonlyArray<AskInput<S["Type"]>>) {
          return yield* Effect.forEach(
            inputs,
            ({ input, label }) =>
              retried(label, DecisionModel.decideSettled(definition, { input })).pipe(
                Effect.map(({ outcomes }) => outcomes),
                Effect.mapError(
                  (error) =>
                    new JudgeError({ reason: `asking about ${label} failed: ${error.message}` }),
                ),
              ),
            { concurrency: CONCURRENT_REQUESTS },
          );
        });

        return Judge.of({ ask, judge });
      }),
    );

  /**
   * `layerWith` over the TypeSafe `DecisionModel` (`liveDecisionModel`). Building it without
   * `TYPESAFE_API_KEY` and no `judge.gatewayTokenEnv` fails with a `JudgeError` that names the
   * variable; a `judge.gatewayTokenEnv` variable that is not set fails naming it.
   */
  static readonly live = (config: Config) =>
    Judge.layerWith(config).pipe(
      Layer.provide(liveDecisionModel(config)),
      Layer.catchTag("ModelKeyError", (error) =>
        Layer.effect(Judge, Effect.fail(new JudgeError({ reason: error.reason }))),
      ),
    );

  /**
   * `live` when `TYPESAFE_API_KEY` or `judge.gatewayTokenEnv` is set, and no `Judge` at all
   * otherwise. Which layer is provided is the whole switch (`spec.refactors.optional-services`):
   * `prd plan` asks for the judge with `Effect.serviceOption` and skips its checkpoints when
   * there is none, so it keeps no flag of its own to agree with this one.
   */
  static readonly whenConfigured = (config: Config) =>
    Layer.unwrap(
      Effect.map(judgingAvailable(config), (available) =>
        available ? Judge.live(config) : Layer.empty,
      ),
    );
}
