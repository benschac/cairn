import { Attempt, defaultConfig, type Reasoning, TaskId } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, Option, Schema } from "effect";
import { historyChoice, rankOf } from "../src/history.ts";

const candidates = Array.map(["costly", "cheap"], (model) => ({
  model,
  modelId: model + "-v1",
  harness: "codex",
  reasoning: "medium" as Reasoning,
  subscription: false,
}));
const outcomes = (count: number) =>
  Array.flatMap(candidates, (candidate) =>
    Array.map(Array.range(1, count), (n) => {
      const id = TaskId.make("t" + n);
      const attempt = Schema.decodeSync(Attempt)({
        task: id,
        n: 1,
        session: null,
        kind: "first",
        model: candidate.model,
        modelId: candidate.modelId,
        reasoning: candidate.reasoning,
        harness: { name: "codex", version: "1" },
        startedAt: "2026-01-01T00:00:00Z",
        endedAt: "2026-01-01T01:00:00Z",
        usage: { input: 1, cachedInput: null, cacheWrite: null, output: 2, reasoning: null },
        cost: candidate.model === "cheap" ? 0.2 : 0.5,
        costSource: "reported",
        route: "api",
        outcome: "verified",
        failure: null,
      });
      return { id, category: "feature", attempts: [attempt], terminal: false, usageEvents: [] };
    }),
  );
it("ranks eligible versions after five completed tasks and enforces thresholds", () => {
  const rank = (count: number) =>
    rankOf("feature", candidates, outcomes(count), defaultConfig.routing);
  expect(rank(4)).toEqual([]);
  expect(rank(5)).toMatchObject([
    { model: "cheap", tasks: 5, costPerVerified: 0.2 },
    { model: "costly", tasks: 5, costPerVerified: 0.5 },
  ]);
  expect(
    rankOf("feature", candidates, outcomes(5), {
      ...defaultConfig.routing,
      thresholds: { firstPass: 0.6, hours: 0.5 },
    }),
  ).toEqual([]);
  expect(Option.getOrThrow(historyChoice(rank(5), false, 0, 1))).toMatchObject({
    explored: true,
    choice: { model: "costly" },
  });
});
it.prop(
  "never explores a gated task or an exploration rate of zero",
  [Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))],
  ([sample]) => {
    const ranked = rankOf("feature", candidates, outcomes(5), defaultConfig.routing);
    expect(Option.getOrThrow(historyChoice(ranked, true, sample, 1)).explored).toBe(false);
    expect(Option.getOrThrow(historyChoice(ranked, false, sample, 0)).explored).toBe(false);
  },
);
it("ranks only on the concrete model ID an attempt recorded", () => {
  // The same tasks without a recorded ID: the manifest's name alone does not say which version ran.
  const unrecorded = Array.map(outcomes(5), (task) => ({
    ...task,
    attempts: Array.map(task.attempts, (attempt) => ({ ...attempt, modelId: null })),
  }));
  expect(rankOf("feature", candidates, unrecorded, defaultConfig.routing)).toEqual([]);
  // A new version of the same name has no history.
  const newer = Array.map(candidates, (candidate) => ({
    ...candidate,
    modelId: candidate.model + "-v2",
  }));
  expect(rankOf("feature", newer, outcomes(5), defaultConfig.routing)).toEqual([]);
});
