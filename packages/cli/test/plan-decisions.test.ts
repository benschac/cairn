import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { TaskDraft, type PlanInput, type PlanResult } from "@prddd/contract";
import { Effect, FileSystem, Layer, Path, Ref, Schema } from "effect";
import { Git } from "../src/git.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { Planner } from "../src/planner.ts";
import { runOperation } from "../src/operations/run.ts";
import { planContinueOperation, planOperation } from "../src/operations/plan.ts";
import { stubPlanner } from "./fixtures/stub-planner.ts";

const input: PlanInput = {
  part: [],
  source: null,
  model: null,
  provider: null,
  respec: false,
  stopAfter: null,
  dryRun: false,
};
const prd =
  "# Notes {#prd.notes}\n\n## Capture {#prd.capture}\n\nKeep a note.\n\nDone when:\n\n- Draft: Reloading keeps the note. {#prd.capture#v1}\n";
const spec =
  "# Spec\n\n## Capture {#spec.capture}\n\n- Implements: `prd.capture`\n- Files: `src/capture.ts`\n\nKeep a note.\n";
const draft = Schema.decodeSync(TaskDraft)({
  category: "feature",
  dependsOn: [],
  files: ["src/capture.ts"],
  model: "sonnet",
  prdSections: ["prd.capture"],
  reasoning: "high",
  specSections: ["spec.capture"],
  title: "Keep a note",
});
const requireDecision = (result: PlanResult) => {
  if (result.kind !== "needs-decision") throw new Error(`Expected decision, got ${result.kind}`);
  return result;
};
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const at = (name: string) => path.join(root, ".cairn", name);
  yield* fs.makeDirectory(path.join(root, ".cairn"));
  yield* fs.writeFileString(at("prd.md"), prd);
  yield* fs.writeFileString(at("events.jsonl"), "");
  const taskCalls = yield* Ref.make(0);
  const services = Layer.mergeAll(
    MainCheckout.fixed(root),
    Git.memory(),
    Layer.succeed(
      Planner,
      stubPlanner({
        spec: () => Effect.succeed(spec),
        tasks: () => Ref.update(taskCalls, (n) => n + 1).pipe(Effect.as([draft])),
      }),
    ),
  );
  const start = runOperation(planOperation, input).pipe(Effect.provide(services));
  const next = (id: string, answer: string | null, answers: Record<string, string> = {}) =>
    runOperation(planContinueOperation, { decision: id, answer, answers }).pipe(
      Effect.provide(services),
    );
  return { fs, at, start, next, taskCalls };
});

it.effect("plans through statements, spec and tasks once without changing approval events", () =>
  Effect.gen(function* () {
    const { fs, at, start, next, taskCalls } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    expect(statements.checkpoint).toBe("statements");
    const reviewed = yield* Effect.map(
      next(statements.decision, null, { "prd.capture#v1": "accept" }),
      requireDecision,
    );
    expect(reviewed.checkpoint).toBe("spec");
    const offered = yield* Effect.map(next(reviewed.decision, "yes"), requireDecision);
    expect(offered.checkpoint).toBe("tasks");
    const hasManifest = yield* fs.exists(at("manifest.json"));
    expect(hasManifest).toBe(false);
    const saved = yield* next(offered.decision, "yes");
    expect(saved.kind).toBe("done");
    const count = yield* Ref.get(taskCalls);
    expect(count).toBe(1);
    const manifest = yield* fs.readFileString(at("manifest.json"));
    expect(manifest).toContain("Keep a note");
    const events = yield* fs.readFileString(at("events.jsonl"));
    expect(events).toBe("");
    const used = yield* Effect.flip(next(offered.decision, "yes"));
    expect(used.code).toBe("decision-used");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("identifies stale reviewed files before invoking the planner or writing a manifest", () =>
  Effect.gen(function* () {
    const { fs, at, start, next, taskCalls } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const reviewed = yield* Effect.map(next(statements.decision, null, {}), requireDecision);
    yield* fs.writeFileString(at("spec.md"), "edited by the reviewer\n");
    const refused = yield* Effect.flip(next(reviewed.decision, "yes"));
    expect(refused.code).toBe("stale-decision");
    expect(refused.changed).toEqual([".cairn/spec.md"]);
    const count = yield* Ref.get(taskCalls);
    expect(count).toBe(0);
    const hasManifest = yield* fs.exists(at("manifest.json"));
    expect(hasManifest).toBe(false);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("retries the same accepted task decision after an interrupted file sequence", () =>
  Effect.gen(function* () {
    const { fs, at, start, next, taskCalls } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const reviewed = yield* Effect.map(next(statements.decision, null, {}), requireDecision);
    const offered = yield* Effect.map(next(reviewed.decision, "yes"), requireDecision);
    const stopped = yield* Effect.flip(
      next(offered.decision, "yes").pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          rename: (from, to) =>
            to === at("spec.md") ? Effect.die("simulated interrupted save") : fs.rename(from, to),
        }),
      ),
    );
    expect(stopped.changed).toContain(".cairn/manifest.json");
    const resumed = yield* next(offered.decision, "yes");
    expect(resumed.kind).toBe("done");
    const count = yield* Ref.get(taskCalls);
    expect(count).toBe(1);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "declines a review, rejects an unknown decision and leaves manifest and events untouched",
  () =>
    Effect.gen(function* () {
      const { fs, at, start, next, taskCalls } = yield* fixture;
      const unknown = yield* Effect.flip(next("d_missingdecision", "yes"));
      expect(unknown.code).toBe("unknown-decision");
      const statements = yield* Effect.map(start, requireDecision);
      const invalid = yield* Effect.flip(next(statements.decision, "yes"));
      expect(invalid.code).toBe("invalid-input");
      const reviewed = yield* Effect.map(next(statements.decision, null, {}), requireDecision);
      const no = yield* next(reviewed.decision, "no");
      expect(no.kind).toBe("stopped");
      const hasManifest = yield* fs.exists(at("manifest.json"));
      const count = yield* Ref.get(taskCalls);
      expect([hasManifest, count]).toEqual([false, 0]);
    }).pipe(Effect.provide(NodeServices.layer)),
);
