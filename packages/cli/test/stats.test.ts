import { expect, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { TaskId } from "@prddd/contract";
import { Array, DateTime, Effect, FileSystem, Path, Schema } from "effect";
import { stats, statsLines, StatsReport } from "../src/commands/stats.ts";
import { MainCheckout } from "../src/main-checkout.ts";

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
