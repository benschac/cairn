import { Judgment } from "@prddd/contract";
import type { Config, Manifest, ManifestTask, Price, SpecIndex } from "@prddd/contract";
import { eligibleOf, priceOf, routingOf } from "@prddd/core/catalog";
import { inputsOf } from "@prddd/core/judging/questions";
import { activeJudge, ratedOf, taskRecommendation } from "@prddd/core/judging/verdicts";
import {
  Array,
  Console,
  DateTime,
  Duration,
  Effect,
  Layer,
  Number,
  Option,
  Order,
  Path,
  Random,
  Record,
  Ref,
  Schema,
  String,
  Struct,
} from "effect";
import { DecisionModel } from "effect/ai";
import { SqlClient } from "effect/sql";

import { JudgeError, judgmentsOf, nameOf, requestsOf } from "./judge.ts";
import type { Request } from "./judge.ts";
import { MainCheckout } from "./main-checkout.ts";
import { checkDatabasePaths } from "./operations/paths.ts";
import { liveDecisionModel } from "./models.ts";
import { migrations, sqliteClient } from "./trace-store.ts";
import { loadConfig, loadManifest, loadPrd, loadSpec, loadSpecIndex } from "./workspace.ts";

/** The decision providers a comparison asks, in the order it asks them. */
export const PROVIDERS = ["typesafe", "openai"] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * The output tokens the cost estimate assumes for each question of a request: the request's output
 * cap. A typed answer is a label and a few numbers, so this is far above what one takes.
 */
export const OUTPUT_TOKENS_PER_QUESTION = 256;

/** How many characters of encoded input the estimate counts as one token. */
const CHARACTERS_PER_TOKEN = 3;

/** A provider to ask: its judge settings and the layer that builds its decision model. */
export interface EvaluationProvider {
  readonly layer: Layer.Layer<DecisionModel.DecisionModel, JudgeError>;
  readonly provider: Provider;
}

/** `config` with `judge.provider` set to `provider`, which picks that provider's model and thresholds. */
const configFor = (config: Config, provider: Provider): Config =>
  Struct.evolve(config, { judge: (judge) => Struct.assign(judge, { provider }) });

/** The pinned model that `provider` is asked. */
export const modelOf = (config: Config, provider: Provider) =>
  activeJudge(configFor(config, provider).judge).model;

/**
 * The catalog price of `provider`'s model: the entry of `routing.catalog` whose `id` or `name` is
 * the model, at the rates in effect at `at`. Without one the comparison cannot start.
 */
const priceFor = (config: Config, provider: Provider, at: DateTime.Utc) => {
  const model = modelOf(config, provider);
  return Effect.fromOption(
    Option.flatMap(
      Array.findFirst(config.routing.catalog.models, (entry) => entry.id === model),
      (entry) => priceOf(entry, at),
    ),
  ).pipe(
    Effect.mapError(
      () =>
        new JudgeError({
          reason: `No price for ${model} in routing.catalog: the paid comparison cannot start.`,
        }),
    ),
  );
};

/**
 * What a request may cost, estimated conservatively: the encoded input's characters divided by 3
 * as input tokens, and the output cap as output tokens, both at the model's catalog price.
 */
export const estimateOf = (price: Price, json: string, questions: number): number => {
  const input = Number.divideUnsafe(String.length(json), CHARACTERS_PER_TOKEN);
  const output = Number.multiply(questions, OUTPUT_TOKENS_PER_QUESTION);
  const rates =
    price.longContext !== undefined && input > price.longContext.above ? price.longContext : price;
  return Number.divideUnsafe(
    Number.sum(
      Number.multiply(input, rates.inputPerMTok),
      Number.multiply(output, rates.outputPerMTok),
    ),
    1_000_000,
  );
};

const ReportedCost = Schema.Struct({ costUsd: Schema.Finite });

/** The cost a provider reports in its response metadata, `{ <provider>: { costUsd } }`, when it does. */
const reportedCostOf = (metadata: Readonly<Record<string, unknown>>, provider: Provider) =>
  Option.map(
    Option.flatMap(Record.get(metadata, provider), Schema.decodeUnknownOption(ReportedCost)),
    Struct.get("costUsd"),
  );

/** A model and reasoning level, as the manifest or a provider assigns them. */
interface Assignment {
  /** The provider's score or probability for `model`, and which of the two it is. */
  readonly confidence: Option.Option<{
    readonly kind: "probability" | "score";
    readonly value: number;
  }>;
  readonly model: string;
  readonly reasoning: string;
}

const labelOf = (model: string, reasoning: string) => `${model}/${reasoning}`;

/**
 * What `provider` assigns a task from its answers: the recommendation of the same catalog and
 * policy the judge uses, when the provider rated the reasoning and the model, which is not asked
 * when the catalog holds one model to choose. None when an answer is missing or unanswered.
 */
const assignmentOf = (
  task: ManifestTask,
  judgments: ReadonlyArray<Judgment>,
  config: Config,
  provider: Provider,
  at: DateTime.Utc,
): Option.Option<Assignment> => {
  const routing = routingOf(config);
  const rated = (question: "model" | "reasoning") =>
    Option.flatMap(
      Array.findFirst(judgments, (judgment) => judgment.question === question),
      (judgment) => ratedOf(judgment.answer),
    );
  const model = rated("model");
  const sole = Array.length(eligibleOf(routing.catalog, routing.access, routing.harnesses)) === 1;
  return Option.flatMap(
    Option.filter(rated("reasoning"), () => Option.isSome(model) || sole),
    () =>
      Option.map(
        Option.fromUndefinedOr(
          taskRecommendation(
            task,
            judgments,
            { judge: configFor(config, provider).judge, routing },
            at,
          ),
        ),
        (recommended): Assignment => ({
          confidence: Option.flatMap(model, (answer) =>
            Option.map(Record.get(answer.probabilities, recommended.model), (value) => ({
              kind: Option.getOrElse(
                Option.fromUndefinedOr(answer.scoreKind),
                () => "probability" as const,
              ),
              value,
            })),
          ),
          model: recommended.model,
          reasoning: recommended.reasoning,
        }),
      ),
  );
};

const UNANSWERED = "unanswered";

const assignmentLabel = (assignment: Option.Option<Assignment>) =>
  Option.match(assignment, {
    onNone: () => UNANSWERED,
    onSome: ({ model, reasoning }) => labelOf(model, reasoning),
  });

const confidenceText = (assignment: Option.Option<Assignment>) =>
  Option.match(Option.flatMap(assignment, Struct.get("confidence")), {
    onNone: () => "",
    onSome: ({ kind, value }) =>
      kind === "score" ? ` (score ${value.toFixed(2)})` : ` (${value.toFixed(2)})`,
  });

/** One request as it was made: what it took and what the provider answered. */
interface Answered {
  readonly assignment: Option.Option<Assignment>;
  readonly cost: number;
  readonly latencyMs: number;
  readonly provider: Provider;
  readonly tokens: { readonly input: number; readonly output: number };
}

const RUN_ID_CHARACTERS = String.split("abcdefghijklmnopqrstuvwxyz0123456789", "");

const newRunId = Effect.map(
  Effect.forEach(Array.range(1, 12), () => Random.choice(RUN_ID_CHARACTERS)),
  (picks) => `run_${Array.join(picks, "")}`,
);

const AnswersJson = Schema.fromJsonString(Schema.Array(Judgment));

/** A percentile of `values` by the nearest-rank method; zero for none. */
export const percentile = (values: ReadonlyArray<number>, fraction: number): number =>
  Option.getOrElse(
    Array.get(
      Array.sort(values, Order.Number),
      Number.max(Math.ceil(Number.multiply(fraction, Array.length(values))) - 1, 0),
    ),
    () => 0,
  );

const dollars = (amount: number) => `$${amount.toFixed(4)}`;

/** What a task's three assignments say: each pair's agreement, and the line that shows them. */
interface Compared {
  readonly disagrees: boolean;
  readonly line: string;
  readonly manifestOpenai: boolean;
  readonly manifestTypesafe: boolean;
  readonly typesafeOpenai: boolean;
}

const comparedOf = (task: ManifestTask, typesafe: Answered, openai: Answered): Compared => {
  const manifest = labelOf(task.model, task.reasoning);
  const [fromTypesafe, fromOpenai] = [
    assignmentLabel(typesafe.assignment),
    assignmentLabel(openai.assignment),
  ];
  // Two abstentions do not agree: a pair agrees only on an assignment both gave.
  const manifestTypesafe = Option.isSome(typesafe.assignment) && manifest === fromTypesafe;
  const manifestOpenai = Option.isSome(openai.assignment) && manifest === fromOpenai;
  const typesafeOpenai =
    Option.isSome(typesafe.assignment) &&
    Option.isSome(openai.assignment) &&
    fromTypesafe === fromOpenai;
  const disagrees = !(manifestTypesafe && manifestOpenai && typesafeOpenai);
  return {
    disagrees,
    line: `${task.id}  manifest ${manifest}  typesafe ${fromTypesafe}${confidenceText(typesafe.assignment)}  openai ${fromOpenai}${confidenceText(openai.assignment)}  ${disagrees ? "disagree" : "agree"}`,
    manifestOpenai,
    manifestTypesafe,
    typesafeOpenai,
  };
};

/** What a comparison reports. */
export interface Evaluation {
  readonly compared: ReadonlyArray<Compared>;
  readonly requests: number;
  readonly runId: string;
  readonly spent: number;
  /** Why the run ended before every task was asked, none when it did not. */
  readonly stopped: Option.Option<string>;
}

/**
 * Asks each provider the task questions for `tasks` and records every request as a row of
 * `evaluations` (`spec.judging.comparing-decision-providers`). It writes nothing else.
 *
 * - Both providers get the same `inputsOf` input, the same catalog and the same policy.
 * - A provider whose model has no catalog price stops the run before the first request.
 * - Requests go one at a time, a task's providers in turn. Before each, the run stops if its
 *   estimate would take the spend past `judge.evaluation.budgetUsd`, or if `maxRequests` have been
 *   sent. Spent is the reported cost where there is one, and the estimate otherwise.
 * - It prints a line per task asked of both providers, then the totals, and why it stopped.
 */
export const evaluate = Effect.fn("evaluate")(function* (options: {
  readonly config: Config;
  readonly manifest: Manifest;
  readonly prd: string;
  readonly providers: ReadonlyArray<EvaluationProvider>;
  readonly spec: string;
  readonly tasks: ReadonlyArray<string>;
  readonly tested?: Parameters<typeof inputsOf>[3];
}) {
  const { config, manifest, providers } = options;
  const sql = yield* SqlClient.SqlClient;
  const at = yield* DateTime.now;
  const chosen = yield* Effect.forEach(Array.dedupe(options.tasks), (id) =>
    Effect.fromOption(Array.findFirst(manifest.tasks, (task) => task.id === id)).pipe(
      Effect.mapError(() => new JudgeError({ reason: `The manifest has no task ${id}` })),
    ),
  );
  if (!Array.isReadonlyArrayNonEmpty(chosen)) {
    return yield* new JudgeError({ reason: "--tasks names no task" });
  }
  const priced = yield* Effect.forEach(providers, (each) =>
    Effect.map(priceFor(config, each.provider, at), (price) => ({ ...each, price })),
  );
  const { budgetUsd, maxRequests } = config.judge.evaluation;
  const requests = yield* requestsOf(
    inputsOf(options.prd, options.spec, manifest, options.tested),
    config.judge.models,
    config.categories,
    undefined,
    routingOf(config),
  );
  const ready = yield* Effect.forEach(priced, ({ layer, price, provider }) =>
    Effect.map(Layer.build(layer), (context) => ({ context, price, provider })),
  );
  const runId = yield* newRunId;
  const spent = yield* Ref.make(0);
  const sent = yield* Ref.make(0);
  const stopped = yield* Ref.make(Option.none<string>());
  const stopAt = (message: string) =>
    Effect.as(Ref.set(stopped, Option.some(message)), Option.none<Answered>());

  /** Sends `request` to one provider unless a limit stops the run first, and records the row. */
  const ask = (
    task: ManifestTask,
    request: Request,
    { context, price, provider }: (typeof ready)[number],
  ) =>
    Effect.gen(function* () {
      const alreadyStopped = yield* Ref.get(stopped);
      if (Option.isSome(alreadyStopped)) return Option.none<Answered>();
      const estimate = estimateOf(price, request.json, Array.length(request.questions));
      const [count, total] = yield* Effect.all([Ref.get(sent), Ref.get(spent)]);
      const label = `${nameOf(request.target)} to ${provider}`;
      if (count >= maxRequests) {
        return yield* stopAt(
          `Stopped before ${label}: ${count} requests sent, the limit of judge.evaluation.maxRequests.`,
        );
      }
      if (total + estimate > budgetUsd) {
        return yield* stopAt(
          `Stopped before ${label}: its estimated cost of ${dollars(estimate)} would take the ${dollars(total)} spent past judge.evaluation.budgetUsd of ${dollars(budgetUsd)}.`,
        );
      }
      yield* Ref.update(sent, Number.increment);
      const [elapsed, reply] = yield* Effect.timed(
        request.ask.pipe(
          Effect.provideContext(context),
          // The provider's own message may echo what it was sent, so only its kind is kept.
          Effect.mapError(
            (error) =>
              new JudgeError({
                reason: `${provider} failed (${error.reason.constructor.name})`,
                target: request.target,
              }),
          ),
        ),
      );
      const judgments = yield* judgmentsOf(
        request,
        reply.outcomes,
        configFor(config, provider).judge,
      );
      const reported = reportedCostOf(reply.metadata, provider);
      const cost = Option.getOrElse(reported, () => estimate);
      yield* Ref.update(spent, Number.sum(cost));
      const assignment = assignmentOf(task, judgments, config, provider, at);
      const answers = yield* Schema.encodeEffect(AnswersJson)(judgments).pipe(
        Effect.mapError(
          (error) => new JudgeError({ reason: error.message, target: request.target }),
        ),
      );
      const { inputTokens, outputTokens } = reply.usage;
      const answered: Answered = {
        assignment,
        cost,
        latencyMs: Duration.toMillis(elapsed),
        provider,
        tokens: {
          input: Option.getOrElse(Option.fromUndefinedOr(inputTokens), () => 0),
          output: Option.getOrElse(Option.fromUndefinedOr(outputTokens), () => 0),
        },
      };
      const now = yield* DateTime.now;
      yield* sql`insert into evaluations ${sql.insert({
        answers,
        assignment: assignmentLabel(assignment),
        at: DateTime.formatIso(now),
        costSource: Option.isSome(reported) ? "reported" : "estimate",
        costUsd: cost,
        disagrees: null,
        input: request.json,
        inputHash: request.hash,
        inputTokens: Option.getOrNull(Option.fromUndefinedOr(inputTokens)),
        latencyMs: answered.latencyMs,
        manifestAssignment: labelOf(task.model, task.reasoning),
        model: modelOf(config, provider),
        outputTokens: Option.getOrNull(Option.fromUndefinedOr(outputTokens)),
        provider,
        runId,
        target: nameOf(request.target),
      })}`;
      return Option.some(answered);
    });

  const asked = yield* Effect.forEach(chosen, (task) =>
    Effect.gen(function* () {
      const request = yield* Effect.fromOption(
        Array.findFirst(requests, ({ target }) => target.kind === "task" && target.id === task.id),
      ).pipe(
        Effect.mapError(
          () => new JudgeError({ reason: `The judge asks nothing of task ${task.id}` }),
        ),
      );
      const replies = yield* Effect.forEach(ready, (each) => ask(task, request, each));
      const answered = Array.getSomes(replies);
      const compared = Option.map(
        Option.all({
          openai: Array.findFirst(answered, ({ provider }) => provider === "openai"),
          typesafe: Array.findFirst(answered, ({ provider }) => provider === "typesafe"),
        }),
        ({ openai, typesafe }) => comparedOf(task, typesafe, openai),
      );
      if (Option.isSome(compared)) {
        yield* sql`update evaluations set disagrees = ${compared.value.disagrees ? 1 : 0}
          where run_id = ${runId} and target = ${nameOf(request.target)}`;
      }
      return { answered, compared };
    }),
  );

  const answered = Array.flatMap(asked, Struct.get("answered"));
  const compared = Array.getSomes(Array.map(asked, Struct.get("compared")));
  const agreement = (pair: "manifestOpenai" | "manifestTypesafe" | "typesafeOpenai") =>
    `${Array.length(Array.filter(compared, (each) => each[pair]))}/${Array.length(compared)}`;
  const latencies = Array.map(answered, Struct.get("latencyMs"));
  const total = yield* Ref.get(spent);
  const why = yield* Ref.get(stopped);
  yield* Effect.forEach(compared, ({ line }) => Console.log(line), { discard: true });
  yield* Console.log(
    `agreement  manifest/typesafe ${agreement("manifestTypesafe")}  manifest/openai ${agreement("manifestOpenai")}  typesafe/openai ${agreement("typesafeOpenai")}`,
  );
  yield* Console.log(
    `latency  p50 ${percentile(latencies, 0.5)} ms  p95 ${percentile(latencies, 0.95)} ms`,
  );
  yield* Console.log(
    `tokens  ${Number.sumAll(Array.map(answered, ({ tokens }) => tokens.input))} in  ${Number.sumAll(Array.map(answered, ({ tokens }) => tokens.output))} out  cost ${dollars(total)} over ${Array.length(answered)} requests`,
  );
  yield* Option.match(why, {
    onNone: () => Effect.void,
    onSome: (message) => Console.log(message),
  });
  return {
    compared,
    requests: Array.length(answered),
    runId,
    spent: total,
    stopped: why,
  } satisfies Evaluation;
}, Effect.scoped);

/**
 * `prd judge --compare --tasks <ids>`: `evaluate` over the checkout's PRD, spec and manifest,
 * recording in `.cairn/cairn.db` and changing no other file. `providers` builds each provider's
 * decision model, and the database is the checkout's.
 */
export const compareProviders = Effect.fn("compareProviders")(function* (
  tasks: ReadonlyArray<string>,
  providersOf: (config: Config) => ReadonlyArray<EvaluationProvider>,
) {
  const [prd, spec, manifest, config] = yield* Effect.all([
    loadPrd,
    loadSpec,
    loadManifest,
    loadConfig,
  ]);
  // As `prd judge` does: with an explicit catalog the tasks carry their gate evidence even when
  // no spec index says which sections are tested.
  const explicit = Array.isReadonlyArrayNonEmpty(config.routing.catalog.models);
  const index = explicit ? yield* loadSpecIndex : Option.none<SpecIndex>();
  return yield* evaluate({
    config,
    manifest,
    prd,
    providers: providersOf(config),
    spec,
    tasks,
    tested: explicit
      ? Option.getOrElse(Option.map(index, Struct.get("sections")), () => [])
      : undefined,
  });
});

/** `.cairn/cairn.db` of the main checkout, migrated, as the comparison's `SqlClient`. */
const evaluationDatabase = Layer.unwrap(
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = yield* (yield* MainCheckout).root;
    yield* checkDatabasePaths(root).pipe(
      Effect.catchDefect(() =>
        Effect.fail(
          new JudgeError({
            reason: "The notes database in .cairn/ must be files of their own, not links.",
          }),
        ),
      ),
    );
    return migrations.pipe(Layer.provideMerge(sqliteClient(path.join(root, ".cairn", "cairn.db"))));
  }),
);

/** `providers` over the live decision models: each provider's key is read when its layer is built. */
export const liveProviders = (config: Config): ReadonlyArray<EvaluationProvider> =>
  Array.map(PROVIDERS, (provider) => ({
    layer: Layer.effectContext(
      Effect.mapError(
        Layer.build(liveDecisionModel(configFor(config, provider))),
        (error) => new JudgeError({ reason: error.message }),
      ),
    ),
    provider,
  }));

/** The command: `compareProviders` with the live providers and the checkout's database. */
export const compareLive = (tasks: ReadonlyArray<string>) =>
  compareProviders(tasks, liveProviders).pipe(Effect.provide(evaluationDatabase));
