import { Config as PrdddConfig, Judgment } from "@prddd/contract";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  Effect,
  FileSystem,
  Layer,
  Option,
  Order,
  Path,
  Predicate,
  Record,
  Ref,
  Schema,
  String,
} from "effect";
import { AiError, DecisionModel } from "effect/ai";
import { SqlClient } from "effect/sql";
import { TestClock, TestConsole } from "effect/testing";

import {
  OUTPUT_TOKENS_PER_QUESTION,
  compareProviders,
  estimateOf,
  percentile,
} from "../src/evaluate.ts";
import type { EvaluationProvider } from "../src/evaluate.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { migrations, sqliteClient } from "../src/trace-store.ts";
import { scriptedDecisions } from "./scripted-judge.ts";
import type { Script } from "./scripted-judge.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeAnswers = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Judgment)));
const decodeConfig = Schema.decodeSync(PrdddConfig);

const PRD = "# Product {#prd.product}\n\n## Store {#prd.store}\n";
const SPEC = "# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: `prd.store`\n";

const taskOf = (id: string, number: number) => ({
  branch: `cairn-mvp/0${number}-store`,
  commits: [],
  dependsOn: [],
  files: ["src/store.ts"],
  humanGate: { reasons: [], required: false },
  id,
  model: "sonnet",
  parent: null,
  prdSections: ["prd.store"],
  reasoning: "high",
  sessions: [],
  specSections: ["spec.store"],
  status: "pending",
  title: `Add the store ${id}`,
  worktree: null,
});

const MANIFEST = encodeJson({
  baseBranch: "main",
  feature: "product",
  tasks: [taskOf("t1", 1), taskOf("t2", 2)],
  version: 1,
});

const price = (input: number, output: number) => ({
  cachedInputPerMTok: 0,
  effective: "1970-01-01",
  inputPerMTok: input,
  outputPerMTok: output,
  source: "test",
});

const entry = (name: string, extra: Record<string, unknown>) => ({
  description: `${name} for tests`,
  harnesses: [],
  id: name,
  name,
  prices: [],
  provider: "anthropic",
  reasoning: [],
  routes: ["subscription"],
  ...extra,
});

/** Two models tasks can use, and the catalog entries that price the judge's two models. */
const catalogOf = (priced: ReadonlyArray<string>) =>
  Array.appendAll(
    [
      entry("sonnet", { harnesses: ["claude-code"], reasoning: ["low", "medium", "high"] }),
      entry("haiku", { harnesses: ["claude-code"], reasoning: ["low", "medium", "high"] }),
    ],
    Array.filter(
      [
        entry("jev-1.14.0", { prices: [price(1, 3)], provider: "typesafe", routes: ["api"] }),
        entry("gpt-6-luna", { prices: [price(2, 6)], provider: "openai", routes: ["api"] }),
      ],
      ({ name }) => Array.contains(priced, name),
    ),
  );

const configJson = (priced: ReadonlyArray<string>, evaluation: Record<string, unknown> = {}) =>
  encodeJson({
    judge: { evaluation },
    routing: {
      access: [{ models: "all", provider: "anthropic", route: "subscription" }],
      catalog: { models: catalogOf(priced), version: "test" },
      harnesses: ["claude-code"],
    },
    version: 1,
  });

const BOTH = ["jev-1.14.0", "gpt-6-luna"];

const JUDGMENTS = '{"judgments":[],"model":"jev-1.14.0","version":1}\n';

/** TypeSafe picks haiku at low; OpenAI keeps the manifest's sonnet at high. */
const typesafeScript: Script = {
  answer: (_title, question) =>
    question === "model"
      ? Option.some({ confidence: 0.91, label: "haiku" })
      : question === "reasoning"
        ? Option.some({ confidence: 0.8, label: "low" })
        : Option.none(),
};

const providers = (
  calls: Ref.Ref<number>,
  options: { readonly metadata?: Record<string, { costUsd: number }> } = {},
): ReadonlyArray<EvaluationProvider> => [
  {
    layer: scriptedDecisions(typesafeScript, {
      onAsk: Effect.andThen(
        Ref.update(calls, (n) => n + 1),
        TestClock.adjust("40 millis"),
      ),
    }),
    provider: "typesafe",
  },
  {
    layer: scriptedDecisions(
      {},
      {
        onAsk: Ref.update(calls, (n) => n + 1),
        ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
      },
    ),
    provider: "openai",
  },
];

/** The files of `.cairn/` once `run` has run in a fresh checkout holding `files`, and the database it used. */
const inCheckout = <A, E, R>(
  files: Record<string, string>,
  run: (sql: SqlClient.SqlClient) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, ".cairn"), { recursive: true });
      yield* Effect.forEach(Record.toEntries(files), ([name, content]) =>
        fs.writeFileString(path.join(root, ".cairn", name), content),
      );
      const result = yield* Effect.flatMap(SqlClient.SqlClient, run).pipe(
        Effect.provide(
          Layer.merge(
            migrations.pipe(Layer.provideMerge(sqliteClient(":memory:"))),
            MainCheckout.fixed(root),
          ),
        ),
      );
      const names = yield* fs.readDirectory(path.join(root, ".cairn"));
      const entries = yield* Effect.forEach(names, (name) =>
        fs.readFileString(path.join(root, ".cairn", name)).pipe(
          Effect.map((text) => [name, text] as const),
          Effect.orElseSucceed(() => [name, ""] as const),
        ),
      );
      return { after: Record.fromEntries(entries), result };
    }),
  ).pipe(Effect.provide(NodeServices.layer));

const checkout = (priced: ReadonlyArray<string>, evaluation: Record<string, unknown> = {}) => ({
  "config.json": configJson(priced, evaluation),
  "judgments.json": JUDGMENTS,
  "manifest.json": MANIFEST,
  "prd.md": PRD,
  "spec.md": SPEC,
});

const Row = Schema.Struct({
  answers: Schema.String,
  assignment: Schema.String,
  costSource: Schema.String,
  costUsd: Schema.Number,
  disagrees: Schema.NullOr(Schema.Number),
  input: Schema.String,
  inputHash: Schema.String,
  latencyMs: Schema.Number,
  manifestAssignment: Schema.String,
  model: Schema.String,
  provider: Schema.String,
  target: Schema.String,
});
type Row = typeof Row.Type;

/** The model question's judgment among a row's answers. */
const modelOf = (judgments: ReadonlyArray<Judgment> | undefined) =>
  Array.findFirst(
    Option.getOrElse(Option.fromUndefinedOr(judgments), () => []),
    (judgment) => judgment.question === "model",
  );

const rowsOf = (sql: SqlClient.SqlClient) =>
  Effect.flatMap(
    sql`select * from evaluations order by id`,
    Schema.decodeUnknownEffect(Schema.Array(Row)),
  );

it.effect("each row records both answers, the manifest's assignment and the disagreement", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make(0);
    const { result } = yield* inCheckout(checkout(BOTH), (sql) =>
      Effect.gen(function* () {
        const done = yield* compareProviders(["t1", "t2"], () =>
          providers(calls, { metadata: { openai: { costUsd: 0.0123 } } }),
        );
        return { done, rows: yield* rowsOf(sql) };
      }),
    );
    const sent_calls_4 = yield* Ref.get(calls);
    expect(sent_calls_4).toBe(4);
    expect(Array.map(result.rows, (row) => [row.target, row.provider])).toEqual([
      ["task t1", "typesafe"],
      ["task t1", "openai"],
      ["task t2", "typesafe"],
      ["task t2", "openai"],
    ]);
    expect(Array.map(result.rows, (row) => row.model)).toEqual([
      "jev-1.14.0",
      "gpt-6-luna",
      "jev-1.14.0",
      "gpt-6-luna",
    ]);
    expect(Array.map(result.rows, (row) => row.assignment)).toEqual([
      "haiku/low",
      "sonnet/high",
      "haiku/low",
      "sonnet/high",
    ]);
    expect(Array.every(result.rows, (row) => row.manifestAssignment === "sonnet/high")).toBe(true);
    expect(Array.every(result.rows, (row) => row.disagrees === 1)).toBe(true);
    // Typed answers: TypeSafe's are probabilities and OpenAI's are scores.
    const [typesafe, openai] = Array.map([result.rows[0], result.rows[1]], (row) =>
      decodeAnswers(row?.answers ?? "[]"),
    );
    expect(Option.map(modelOf(typesafe), (j) => j.provider)).toEqual(Option.some("typesafe"));
    expect(Option.map(modelOf(openai), (j) => j.provider)).toEqual(Option.some("openai"));
    const scored = (kind: string) =>
      Option.exists(
        Option.map(modelOf(kind === "score" ? openai : typesafe), (j) => j.answer),
        Schema.is(Schema.Struct({ scoreKind: Schema.Literal(kind) })),
      );
    expect(scored("score")).toBe(true);
    expect(scored("probability")).toBe(true);
    // Latency is the time of the request, and a reported cost is kept over the estimate.
    expect(Array.map(result.rows, (row) => row.latencyMs)).toEqual([40, 0, 40, 0]);
    expect(Array.map(result.rows, (row) => row.costSource)).toEqual([
      "estimate",
      "reported",
      "estimate",
      "reported",
    ]);
    expect(result.rows[1]?.costUsd).toBe(0.0123);
    expect(result.done.requests).toBe(4);
    expect(Option.isNone(result.done.stopped)).toBe(true);
    const printed = yield* TestConsole.logLines;
    expect(printed).toContain(
      "t1  manifest sonnet/high  typesafe haiku/low (0.91)  openai sonnet/high (score 0.90)  disagree",
    );
    expect(printed).toContain(
      "agreement  manifest/typesafe 0/2  manifest/openai 2/2  typesafe/openai 0/2",
    );
    expect(printed).toContain("latency  p50 0 ms  p95 40 ms");
  }),
);

it.effect("the run stops before a request whose estimate would pass the budget", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make(0);
    const first = yield* inCheckout(checkout(BOTH), (sql) =>
      compareProviders(["t1"], () => providers(calls)).pipe(Effect.zip(rowsOf(sql))),
    );
    const [priced, rows] = first.result;
    expect(priced.spent).toBeGreaterThan(0);
    // A budget that fits the first request but not both.
    const calls2 = yield* Ref.make(0);
    const capped = yield* inCheckout(checkout(BOTH, { budgetUsd: priced.spent * 0.75 }), (sql) =>
      compareProviders(["t1", "t2"], () => providers(calls2)).pipe(Effect.zip(rowsOf(sql))),
    );
    const [done, cappedRows] = capped.result;
    expect(Array.length(rows)).toBe(2);
    const sent_calls2_1 = yield* Ref.get(calls2);
    expect(sent_calls2_1).toBe(1);
    expect(Array.map(cappedRows, (row) => row.provider)).toEqual(["typesafe"]);
    expect(done.spent).toBeLessThanOrEqual(priced.spent * 0.75);
    expect(Option.exists(done.stopped, String.includes("judge.evaluation.budgetUsd"))).toBe(true);
    expect(Option.exists(done.stopped, String.includes("task t1 to openai"))).toBe(true);
    const printed = yield* TestConsole.logLines;
    expect(
      Array.some(
        printed,
        (line) =>
          Predicate.isString(line) && String.startsWith("Stopped before task t1 to openai")(line),
      ),
    ).toBe(true);
  }),
);

it.effect("the run stops after maxRequests requests", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make(0);
    const { result } = yield* inCheckout(checkout(BOTH, { maxRequests: 3 }), (sql) =>
      compareProviders(["t1", "t2"], () => providers(calls)).pipe(Effect.zip(rowsOf(sql))),
    );
    const sent_calls_3 = yield* Ref.get(calls);
    expect(sent_calls_3).toBe(3);
    expect(Array.length(result[1])).toBe(3);
    expect(Option.exists(result[0].stopped, String.includes("judge.evaluation.maxRequests"))).toBe(
      true,
    );
    // The task cut short is recorded but not compared.
    expect(Array.map(result[1], (row) => row.disagrees)).toEqual([1, 1, null]);
  }),
);

it.effect("a judge model with no catalog price refuses to start, with no request and no row", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make(0);
    const { result } = yield* inCheckout(checkout(["jev-1.14.0"]), (sql) =>
      Effect.flip(compareProviders(["t1"], () => providers(calls))).pipe(Effect.zip(rowsOf(sql))),
    );
    expect(result[0].message).toBe(
      "No price for gpt-6-luna in routing.catalog: the paid comparison cannot start.",
    );
    const sent_calls_0 = yield* Ref.get(calls);
    expect(sent_calls_0).toBe(0);
    expect(result[1]).toEqual([]);
  }),
);

it.effect("a task the manifest lacks refuses to start", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make(0);
    const { result } = yield* inCheckout(checkout(BOTH), () =>
      Effect.flip(compareProviders(["t1", "t9"], () => providers(calls))),
    );
    expect(result.message).toBe("The manifest has no task t9");
    const sent_calls_0 = yield* Ref.get(calls);
    expect(sent_calls_0).toBe(0);
  }),
);

it.effect(
  "the manifest and judgments.json are unchanged byte for byte, and nothing else is written",
  () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const files = checkout(BOTH);
      const { after } = yield* inCheckout(files, () =>
        compareProviders(["t1", "t2"], () => providers(calls)),
      );
      const sent_calls_4 = yield* Ref.get(calls);
      expect(sent_calls_4).toBe(4);
      expect(after["manifest.json"]).toBe(files["manifest.json"]);
      expect(after["judgments.json"]).toBe(files["judgments.json"]);
      expect(Array.sort(Record.keys(after), Order.String)).toEqual(
        Array.sort(Record.keys(files), Order.String),
      );
    }),
);

/** A provider that refuses every question. */
const refusing = Layer.effect(
  DecisionModel.DecisionModel,
  DecisionModel.make({
    decide: ({ decisions }) =>
      Effect.succeed({
        answers: Record.map(decisions, () => ({ _tag: "Refusal" as const })),
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
  }),
);

/** A provider whose request fails with a message that echoes a secret it was sent. */
const failing = Layer.effect(
  DecisionModel.DecisionModel,
  DecisionModel.make({
    decide: () =>
      Effect.fail(
        AiError.make({
          method: "decide",
          module: "Test",
          reason: new AiError.InvalidRequestError({ description: "rejected key sk-secret-value" }),
        }),
      ),
  }),
);

it.effect("two providers that both abstain do not count as agreeing with each other", () =>
  Effect.gen(function* () {
    const { result } = yield* inCheckout(checkout(BOTH), () =>
      compareProviders(["t1", "t2"], () => [
        { layer: refusing, provider: "typesafe" },
        { layer: refusing, provider: "openai" },
      ]),
    );
    expect(Array.every(result.compared, (each) => each.disagrees)).toBe(true);
    const printed = yield* TestConsole.logLines;
    expect(printed).toContain(
      "t1  manifest sonnet/high  typesafe unanswered  openai unanswered  disagree",
    );
    expect(printed).toContain(
      "agreement  manifest/typesafe 0/2  manifest/openai 0/2  typesafe/openai 0/2",
    );
  }),
);

it.effect("a provider's failure names the provider and its kind, never its message", () =>
  Effect.gen(function* () {
    const { result } = yield* inCheckout(checkout(BOTH), () =>
      Effect.flip(
        compareProviders(["t1"], () => [
          { layer: failing, provider: "typesafe" },
          { layer: failing, provider: "openai" },
        ]),
      ),
    );
    expect(result.message).toBe("Judging task t1 failed: typesafe failed (InvalidRequestError)");
    expect(result.message).not.toContain("sk-secret-value");
  }),
);

const stub = decodeConfig({}).routing.catalog;

it.prop(
  "an estimate is the characters over three as input and the output cap as output, at the catalog price",
  [Schema.String, Schema.Int.check(Schema.isBetween({ maximum: 12, minimum: 1 }))],
  ([text, questions]) => {
    const rates = price(2, 6);
    const expected =
      ((String.length(text) / 3) * 2 + questions * OUTPUT_TOKENS_PER_QUESTION * 6) / 1_000_000;
    expect(Math.abs(estimateOf({ ...rates }, text, questions) - expected)).toBeLessThan(1e-12);
    expect(estimateOf(rates, `${text}x`, questions)).toBeGreaterThan(
      estimateOf(rates, text, questions),
    );
    expect(stub.models).toEqual([]);
  },
);

it.prop(
  "a percentile is one of the values, and p95 is at least p50",
  [Schema.Array(Schema.Int)],
  ([values]) => {
    const p50 = percentile(values, 0.5);
    const p95 = percentile(values, 0.95);
    expect(p95).toBeGreaterThanOrEqual(p50);
    expect(Array.isReadonlyArrayEmpty(values) ? p50 === 0 : Array.contains(values, p50)).toBe(true);
  },
);
