import { expect, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { Attempt, Config, Judgment, TaskId, UsageEvent } from "@prddd/contract";
import {
  Array,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Record,
  Schema,
  String,
} from "effect";
import { SqlClient } from "effect/sql";
import { SIDE_QUESTIONS } from "@prddd/core/judging/side-questions";
import { TestConsole } from "effect/testing";
import {
  judgeStats,
  judgeStatsWith,
  stats,
  statsOf,
  statsLines,
  StatsReport,
} from "../src/commands/stats.ts";
import { JudgeStats } from "@prddd/core/judge-stats";
import { sha256Of } from "../src/judge.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { migrations, sqliteClient, TraceStore } from "../src/trace-store.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const id = TaskId.make("t1");
const manifest = {
  version: 1,
  baseBranch: "main",
  feature: "feature",
  tasks: [
    {
      branch: "plan/01-build",
      commits: [],
      dependsOn: [],
      files: [],
      humanGate: { reasons: [], required: false },
      id,
      model: "a",
      parent: null,
      prdSections: ["prd.feature"],
      reasoning: "high",
      sessions: [],
      specSections: ["spec.feature"],
      status: "pending",
      title: "Build",
      worktree: null,
      category: "feature",
    },
  ],
};
const events = Array.map(["running", "done"], (status, i) =>
  encode({
    ts: `2026-01-0${i + 1}T00:00:00Z`,
    taskId: id,
    status,
    model: "a-v1",
    reasoning: "high",
    harness: { name: "codex", version: "1" },
    route: "subscription",
    usage: { input: 123, output: 12, cachedInput: 4, cacheWrite: 0, reasoning: 2 },
  }),
);

it.effect(
  "reads scripted events locally, reports subscription tokens and exclusions, and filters on the first start",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem,
        path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const directory = path.join(root, ".cairn");
      yield* fs.makeDirectory(directory);
      const mf = path.join(directory, "manifest.json"),
        ef = path.join(directory, "events.jsonl");
      yield* fs.writeFileString(mf, encode(manifest));
      yield* fs.writeFileString(ef, Array.join(events, "\n"));
      const report = yield* stats({ json: true }).pipe(Effect.provide(MainCheckout.fixed(root)));
      const decoded = yield* Schema.decodeEffect(Schema.fromJsonString(StatsReport))(
        encode(report),
      );
      expect(decoded).toEqual(report);
      expect(report.groups).toMatchObject([
        {
          category: "feature",
          model: "a-v1",
          metrics: { tasks: 1, costPerVerified: null, leftOut: { tasks: 1, attempts: 1 } },
          tokens: { input: 123, output: 12 },
        },
      ]);
      expect(Array.join(statsLines(report), "\n")).toContain("1 attempts (subscription)");
      const later = yield* stats({
        json: true,
        since: DateTime.makeUnsafe("2026-01-02T00:00:00Z"),
      }).pipe(Effect.provide(MainCheckout.fixed(root)));
      expect(later.groups).toEqual([]);
      const files = yield* fs.readDirectory(directory);
      expect(files).toEqual(["events.jsonl", "manifest.json"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("prints each line of the table as it is, with nothing after it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem,
      path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(root, ".cairn");
    yield* fs.makeDirectory(directory);
    yield* fs.writeFileString(path.join(directory, "manifest.json"), encode(manifest));
    yield* fs.writeFileString(path.join(directory, "events.jsonl"), Array.join(events, "\n"));
    const report = yield* stats({ json: false }).pipe(Effect.provide(MainCheckout.fixed(root)));
    const printed = yield* TestConsole.logLines;
    expect(printed).toEqual(statsLines(report));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "leaves out the wait for approval of a task its commits gated, whatever its plan-time gate",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem,
        path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const directory = path.join(root, ".cairn");
      yield* fs.makeDirectory(directory);
      yield* fs.writeFileString(path.join(directory, "manifest.json"), encode(manifest));
      // Not gated at plan time; its commits gated it, so a human approved it two days later.
      yield* fs.writeFileString(
        path.join(directory, "events.jsonl"),
        Array.join(
          [
            encode({ ts: "2026-01-01T00:00:00Z", taskId: id, status: "running" }),
            encode({ ts: "2026-01-01T01:00:00Z", taskId: id, status: "blocked_on_human" }),
            encode({ ts: "2026-01-03T01:00:00Z", taskId: id, status: "done", actor: "human:ann" }),
          ],
          "\n",
        ),
      );
      const report = yield* stats({ json: true }).pipe(Effect.provide(MainCheckout.fixed(root)));
      // The attempt ends at blocked_on_human, an hour in, not at the approval.
      expect(report.groups).toMatchObject([{ metrics: { tasks: 1, medianHoursToDone: 1 } }]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("counts only review notes as findings", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem,
      path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(root, ".cairn");
    yield* fs.makeDirectory(directory);
    yield* fs.writeFileString(path.join(directory, "manifest.json"), encode(manifest));
    yield* fs.writeFileString(path.join(directory, "events.jsonl"), Array.join(events, "\n"));
    const report = yield* Effect.gen(function* () {
      const store = yield* TraceStore;
      // A review and a plain note, both labelled bug: only the review is a finding.
      yield* Effect.forEach(["review", "note"] as const, (kind) =>
        store.addNote({
          anchor: "/task/t1",
          author: "human:ann",
          body: "The empty case crashes.",
          kind,
          label: { label: "bug", probability: 0.9 },
          resolvedAt: null,
          session: null,
          status: "open",
          task: id,
        }),
      );
      return yield* stats({ json: true });
    }).pipe(Effect.provide(TraceStore.layer.pipe(Layer.provideMerge(MainCheckout.fixed(root)))));
    expect(report.groups).toMatchObject([{ metrics: { tasks: 1, findingsPerVerified: 1 } }]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("uses the selected harness estimate and the catalog-resolved charge for an unreported usage-event cost", () => {
  const at = "2026-01-01T00:00:00Z";
  const usage = { input: 100, cachedInput: 0, cacheWrite: 0, output: 10, reasoning: null };
  const attempt = Schema.decodeSync(Attempt)({
    task: id,
    n: 1,
    kind: "first",
    session: null,
    model: "worker-v1",
    modelId: "worker-v1",
    reasoning: "high",
    harness: { name: "second", version: "1" },
    startedAt: at,
    endedAt: at,
    usage,
    cost: 1,
    costSource: "reported",
    route: "api",
    outcome: "verified",
    failure: null,
  });
  const review = Schema.decodeSync(UsageEvent)({
    v: 1,
    kind: "usage",
    ts: at,
    taskId: id,
    session: "s_abcdef",
    purpose: "review",
    model: "worker-v1",
    reasoning: "high",
    harness: { name: "second", version: "1" },
    route: "api",
    usage,
    cost: null,
  });
  const config = Schema.decodeUnknownSync(Config)({
    routing: {
      catalog: {
        version: "test",
        models: [
          {
            name: "worker",
            id: "worker-v1",
            description: "fixture",
            provider: "openai",
            reasoning: ["high"],
            harnesses: ["second"],
            routes: ["api"],
            prices: [
              {
                effective: "2025-01-01",
                source: "fixture",
                inputPerMTok: 1,
                cachedInputPerMTok: 0.5,
                outputPerMTok: 2,
              },
            ],
          },
        ],
      },
    },
  });
  const candidate = { model: "worker-v1", reasoning: "high", tasks: 20, firstPass: 1, leftOut: 0 };
  const history = {
    constraints: [],
    explored: true,
    candidates: [
      { ...candidate, harness: "first", costPerVerified: 1 },
      { ...candidate, harness: "second", costPerVerified: 2 },
    ],
  };
  const row = {
    at,
    inputHash: String.repeat(64)("b"),
    target: { kind: "task", id },
    question: "history",
    round: 1,
    verdict: "pass",
    action: "none",
    message: "choice",
    answer: { unanswered: "Missing", description: "test" },
    recommendation: {
      model: "worker",
      modelId: "worker-v1",
      reasoning: "high",
      source: "history",
      applied: true,
      evidence: [],
      policy: "test",
      uncertainties: [],
      alternative: null,
    },
  };
  const judgments = Array.map(
    [history, { ...history, explored: false, selectedHarness: "second" }],
    (j) => Schema.decodeUnknownSync(Judgment)({ ...row, history: j }),
  );
  const report = statsOf(
    [{ id, attempts: [attempt], usageEvents: [review], terminal: false }],
    judgments,
    config,
    {},
  );
  expect(Array.map(report.routed, (r) => r.estimated)).toEqual([2, 2]);
  // A row names the reasoning and harness of both choices, which can differ where the models match.
  expect(report.routed[0]).toMatchObject({
    fromReasoning: "high",
    recommendedReasoning: "high",
    recommendedHarness: "second",
    ranReasoning: "high",
    ranHarness: "second",
  });
  expect(statsLines(report)).toContain(
    "  t1  worker-v1 high → worker-v1 high second  ran worker-v1 high second  estimated $2.00  cost $1.00  (1 attempts, verified)",
  );
  expect(report.groups[0]?.metrics.leftOut.tasks).toBe(0);
  expect(report.groups[0]?.leftOutReasons).toEqual([]);
});

/** A stored example as `prd judge` writes it, with the columns the scores do not read left empty. */
interface Seed {
  readonly answer: unknown;
  readonly at?: string;
  readonly id: string;
  readonly question: string;
  readonly side?: ReadonlyArray<{
    readonly hash: string;
    readonly probability: number;
    readonly wording: string;
  }>;
  readonly target: unknown;
  readonly verdict: "pass" | "flag" | "unsure";
}

const sectionTarget = { id: "spec.store", kind: "section" };

/** A fixed `faithful` answer of the section target. */
const faithfulSeed = (key: string, verdict: Seed["verdict"], side: Seed["side"] = []): Seed => ({
  answer: { probability: verdict === "pass" ? 0.99 : 0.01 },
  id: key,
  question: "faithful",
  side,
  target: sectionTarget,
  verdict,
});

/** A repository holding the examples and labels given, opened to read with `prd stats --judge`. */
const judged = (
  seeds: ReadonlyArray<Seed>,
  labels: ReadonlyArray<
    readonly [example: string, question: string, answer: unknown, actor: string]
  >,
  files: Record<string, string> = {
    ".cairn/manifest.json": encode(manifest),
    ".cairn/events.jsonl": Array.join(events, "\n"),
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    yield* fs.makeDirectory(path.join(root, ".cairn"), { recursive: true });
    yield* Effect.forEach(
      Record.toEntries(files),
      ([name, content]) => fs.writeFileString(path.join(root, name), content),
      { discard: true },
    );
    const run = <A>(use: (sql: SqlClient.SqlClient) => Effect.Effect<A, unknown>) =>
      SqlClient.SqlClient.use(use).pipe(
        Effect.provide(
          migrations.pipe(Layer.provideMerge(sqliteClient(path.join(root, ".cairn", "cairn.db")))),
        ),
        Effect.orDie,
      );
    const seed = (rows: typeof seeds, given: typeof labels) =>
      run((sql) =>
        Effect.forEach(
          rows,
          (row) =>
            sql`insert into judge_examples ${sql.insert({
              answers: encode([{ answer: row.answer, question: row.question }]),
              at: row.at ?? "2025-12-31T00:00:00Z",
              call: `call-${row.id}`,
              criteria: "null",
              id: row.id,
              input: "{}",
              inputHash: String.repeat(64)("0"),
              model: "m",
              provider: "p",
              question: row.question,
              side: encode(
                Array.map(row.side ?? [], ({ hash, probability, wording }) => ({
                  answer: { probability },
                  id: "named",
                  wording,
                  wordingHash: hash,
                })),
              ),
              sideKey: "",
              target: encode(row.target),
              verdict: row.verdict,
              wording: "null",
            })}`,
          { discard: true },
        ).pipe(
          Effect.andThen(
            Effect.forEach(
              given,
              ([example, question, answer, actor]) =>
                sql`insert into labels ${sql.insert({
                  actor,
                  answer: encode(answer),
                  at: "2026-01-02T00:00:00Z",
                  exampleId: example,
                  id: `${example}:${question}:${actor}`,
                  question,
                })}`,
              { discard: true },
            ),
          ),
        ),
      );
    yield* seed(seeds, labels);
    // The console keeps what every run printed, so each run gives only its own lines.
    const lines = Effect.gen(function* () {
      const earlier = yield* TestConsole.logLines;
      const before = Array.length(earlier);
      yield* judgeStats({ json: false });
      const all = yield* TestConsole.logLines;
      return Array.filter(Array.drop(all, before), Predicate.isString);
    }).pipe(Effect.provide(MainCheckout.fixed(root)));
    return { lines, root, run, seed };
  });

const yesLabel = { type: "yesNo", value: "yes" };
const noLabel = { type: "yesNo", value: "no" };

const numbered = (prefix: string, n: number) => Array.makeBy(n, (i) => `${prefix}${i}`);

const NAMED = Option.getOrThrow(Array.head(SIDE_QUESTIONS.faithful)).wording;
const BEFORE = "Every behaviour it names has a sentence.";
const sideOf = (wording: string, probability: number) => [
  { hash: sha256Of(wording), probability, wording },
];

it.effect(
  "prints, per question, its labels by source, how often the verdict agreed and the pass, flag and unsure split",
  () =>
    Effect.gen(function* () {
      const yesIds = numbered("y", 20);
      const noIds = numbered("n", 10);
      const seeds: ReadonlyArray<Seed> = Array.flatten([
        // 18 yes labels the judge passed, 2 it flagged.
        Array.map(yesIds, (key, i) =>
          faithfulSeed(key, i < 18 ? "pass" : "flag", sideOf(NAMED, i < 10 ? 0.99 : 0.01)),
        ),
        // 8 no labels the judge flagged, 2 it passed.
        Array.map(noIds, (key, i) =>
          faithfulSeed(key, i < 8 ? "flag" : "pass", sideOf(NAMED, i < 4 ? 0.99 : 0.01)),
        ),
        [faithfulSeed("d0", "pass")],
        // Two examples judged before the side question was reworded.
        [
          faithfulSeed("r0", "pass", sideOf(BEFORE, 0.99)),
          faithfulSeed("r1", "pass", sideOf(BEFORE, 0.99)),
        ],
        // t1's judgments, before its first attempt.
        [
          {
            answer: { label: "right", probabilities: { right: 0.9 } },
            id: "t1-size",
            question: "size",
            target: { id: "t1", kind: "task" },
            verdict: "pass" as const,
          },
          {
            answer: { label: "a-v1", probabilities: { "a-v1": 0.9 } },
            id: "t1-model",
            question: "model",
            target: { id: "t1", kind: "task" },
            verdict: "pass" as const,
          },
        ],
      ]);
      const labels = Array.flatten([
        Array.map(yesIds, (key) => [key, "faithful", yesLabel, "human:Ada"] as const),
        Array.map(noIds, (key) => [key, "faithful", noLabel, "human:Ada"] as const),
        [
          ["d0", "faithful", yesLabel, "human:Ada"] as const,
          ["d0", "faithful", noLabel, "human:Grace"] as const,
          ["r0", "faithful", yesLabel, "human:Ada"] as const,
          ["r1", "faithful", noLabel, "human:Ada"] as const,
        ],
      ]);
      const { lines, root } = yield* judged(seeds, labels);
      const printed = yield* lines;
      expect(printed).toEqual([
        "judge",
        "  section faithful  33 labels (person 33 · outcome 0 · disputed 1)   agrees 84%",
        "    no   pass 3 · flag 8 · unsure 0",
        "    yes  pass 19 · flag 2 · unsure 0",
        `    side "${NAMED}"`,
        "      when yes: label yes 10 · no 4    when no: label yes 10 · no 6",
        `    side "${BEFORE}" (earlier wording)`,
        "      when yes: label yes 1 · no 1    when no: label yes 0 · no 0",
        "  task model        1 labels (person 0 · outcome 1)   rates at 30 labels",
        "  task size         1 labels (person 0 · outcome 1)   rates at 30 labels",
      ]);
      const earlier = yield* TestConsole.logLines;
      const before = Array.length(earlier);
      const report = yield* judgeStats({ json: true }).pipe(
        Effect.provide(MainCheckout.fixed(root)),
      );
      const after = yield* TestConsole.logLines;
      const printedJson = Array.filter(Array.drop(after, before), Predicate.isString);
      expect(Array.length(printedJson)).toBe(1);
      const decoded = yield* Schema.decodeEffect(Schema.fromJsonString(JudgeStats))(
        printedJson[0] ?? "",
      );
      expect(decoded).toEqual(report);
      expect(Array.map(decoded.questions, (entry) => [entry.question, entry.labels])).toEqual([
        ["faithful", 33],
        ["model", 1],
        ["size", 1],
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "shows a question's count and no rates at 29 labels, and its rates at the thirtieth",
  () =>
    Effect.gen(function* () {
      const ids = Array.makeBy(30, (i) => `f${i}`);
      const seeds = Array.map(ids, (key) => faithfulSeed(key, "pass"));
      const labels = Array.map(ids, (key) => [key, "faithful", yesLabel, "human:Ada"] as const);
      const { lines, seed } = yield* judged(Array.take(seeds, 29), Array.take(labels, 29), {});
      const one = yield* lines;
      expect(Array.filter(one, String.includes("faithful"))).toEqual([
        "  section faithful  29 labels (person 29 · outcome 0)   rates at 30 labels",
      ]);
      yield* seed(Array.drop(seeds, 29), Array.drop(labels, 29));
      const two = yield* lines;
      expect(Array.filter(two, String.includes("faithful"))).toEqual([
        "  section faithful  30 labels (person 30 · outcome 0)   agrees 100%",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("refuses a category or a since date, which it does not apply, and prints nothing", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const refusals = yield* Effect.forEach(
      [
        { category: Option.some("feature"), json: false, since: Option.none<string>() },
        { category: Option.none<string>(), json: true, since: Option.some("2026-01-01") },
      ],
      (options) =>
        Effect.flip(judgeStatsWith(options)).pipe(Effect.provide(MainCheckout.fixed(root))),
    );
    expect(Array.map(refusals, ({ _tag }) => _tag)).toEqual([
      "JudgeStatsRefused",
      "JudgeStatsRefused",
    ]);
    const printed = yield* TestConsole.logLines;
    expect(printed).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("says so when nothing is labelled, and creates no database", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const report = yield* judgeStats({ json: false }).pipe(
      Effect.provide(MainCheckout.fixed(root)),
    );
    expect(report.questions).toEqual([]);
    const printed = yield* TestConsole.logLines;
    const created = yield* fs.exists(path.join(root, ".cairn", "cairn.db"));
    expect(printed).toEqual(["judge", "  no labelled examples"]);
    expect(created).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
