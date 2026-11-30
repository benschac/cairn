import { expect, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { Attempt, Config, Judgment, TaskId, UsageEvent } from "@prddd/contract";
import { Array, DateTime, Effect, FileSystem, Layer, Path, Schema, String } from "effect";
import { TestConsole } from "effect/testing";
import { stats, statsOf, statsLines, StatsReport } from "../src/commands/stats.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { TraceStore } from "../src/trace-store.ts";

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
