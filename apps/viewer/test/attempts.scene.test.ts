import { UiStruct } from "@effect/ui";
import { Attempt, TaskId, TraceJudgment, type TraceTask } from "@prddd/contract";
import { it } from "@effect/vitest";
import { Array, Effect, Option, Schema } from "effect";

import { demoTrace } from "../src/demo.ts";
import { Screen, TraceData } from "../src/model.ts";
import {
  containing,
  data,
  detailDividerRunning,
  loaded,
  readerMounted,
  viewerScene,
} from "./fixtures.ts";

const usage = { input: 100, cachedInput: 0, cacheWrite: 0, output: 50, reasoning: 0 };
const attempt = (n: number, fields: object) =>
  Schema.decodeSync(Attempt)({
    task: "t1",
    n,
    session: null,
    kind: "first",
    model: "sonnet",
    modelId: null,
    reasoning: "medium",
    harness: { name: "claude-code", version: "2.1.0" },
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:01:30.000Z",
    usage,
    cost: 0.25,
    costSource: "priced",
    route: "api",
    outcome: "verified",
    failure: null,
    ...fields,
  });

const judgment = (question: "model" | "history", fields: object) =>
  Schema.decodeSync(TraceJudgment)({
    action: "routed",
    answer: { probability: 0.5 },
    at: "2026-01-01T00:00:00.000Z",
    inputHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    message: "m",
    question,
    round: 1,
    stale: false,
    target: { kind: "task", id: "t1" },
    verdict: "pass",
    ...fields,
  });

const subject: TraceTask = Option.getOrThrow(Array.head(demoTrace.tasks));
const id = TaskId.make(subject.id);

it.effect("a task's detail lists its attempts and the routing decision that chose its model", () =>
  Effect.gen(function* () {
    const taskJudgments = [
      judgment("model", {
        target: { kind: "task", id },
        recommendation: {
          model: "sonnet",
          modelId: "claude-sonnet-5-5",
          reasoning: "medium",
          source: "history",
          applied: true,
          evidence: ["sonnet verified 4 of 5 tasks first time"],
          policy: "p",
          uncertainties: [],
          alternative: { model: "opus", reasoning: "high" },
        },
      }),
      judgment("history", {
        target: { kind: "task", id },
        history: {
          candidates: [
            {
              model: "sonnet",
              reasoning: "medium",
              harness: "claude-code",
              tasks: 5,
              costPerVerified: 0.3,
              firstPass: 0.8,
              leftOut: 0,
            },
          ],
          constraints: [],
          explored: false,
        },
      }),
    ];
    const attempts = [
      attempt(1, { task: id, outcome: "failed", failure: "checks" }),
      attempt(2, { task: id, kind: "escalation", cost: null, costSource: "unknown" }),
    ];
    const trace = {
      ...demoTrace,
      judgments: Array.appendAll(demoTrace.judgments, taskJudgments),
      tasks: Array.map(demoTrace.tasks, (each) =>
        each.id === id ? { ...each, attempts, terminal: true, commits: [] } : each,
      ),
    };
    const model = UiStruct.evolve(loaded, {
      trace: () => TraceData.Success({ data: trace }),
      screen: () => Screen.Reader(),
      detail: () => [{ id, kind: "task" as const }],
    });
    const s = yield* viewerScene(model);
    s.pipe(readerMounted, detailDividerRunning)
      .expect(data("attempt"))
      .toHaveCount(2)
      .expect(data("attempt", "1"))
      .toHaveText(containing("#1 first"))
      .expect(data("attempt", "1"))
      .toHaveText(containing("(checks)"))
      .expect(data("attempt", "2"))
      .toHaveText(containing("#2 escalation"))
      .expect(data("attempt", "2"))
      .toHaveText(containing("claude-code 2.1.0"))
      .expect(data("attempt", "2"))
      .toHaveText(containing("1m 30s"))
      .expect(data("attempt", "1"))
      .toHaveText(containing("$0.25"))
      .expect(data("attempt", "2"))
      .toHaveText(containing("unknown"))
      .expect(data("attempts-stopped"))
      .toHaveText("Stopped at its limit of 2 attempts")
      .expect(data("routing", "history"))
      .toHaveText(containing("medium, applied"))
      .expect(data("routing-alternative"))
      .toHaveText(containing("opus"))
      .expect(data("routing-candidates"))
      .toHaveText(containing("5 tasks"));
  }),
);
