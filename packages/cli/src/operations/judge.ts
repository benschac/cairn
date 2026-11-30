import { operations } from "@prddd/contract";
import { Array, Effect, Option, Struct } from "effect";
import { judgePlan } from "../commands/judge.ts";
import { JUDGING_SKIPPED } from "../commands/plan.ts";
import { Judge } from "../judge.ts";
import { loadConfig } from "../workspace.ts";
import { OperationContext } from "./run.ts";
import { toolFailure } from "./tool-error.ts";

export const judgeOperation = Struct.assign(operations.judge, {
  run: Effect.fn("judge.operation")(
    function* (input: typeof operations.judge.input.Type) {
      const judge = yield* Effect.serviceOption(Judge);
      if (Option.isNone(judge)) {
        const { progress } = yield* OperationContext;
        yield* progress(JUDGING_SKIPPED);
        return { judgments: [], flags: 0 };
      }
      const { judgments } = yield* judgePlan(input).pipe(Effect.provideService(Judge, judge.value));
      return {
        judgments,
        flags: Array.length(Array.filter(judgments, (j) => j.verdict === "flag")),
      };
    },
    Effect.mapError(
      toolFailure("judge-failed", "Check the planning files and judge configuration."),
    ),
  ),
});
export const liveJudgeOperation = Struct.assign(judgeOperation, {
  run: (input: typeof operations.judge.input.Type) =>
    Effect.flatMap(loadConfig, (config) =>
      judgeOperation.run(input).pipe(Effect.provide(Judge.whenConfigured(config))),
    ).pipe(Effect.mapError(toolFailure("judge-failed", "Check the judge configuration."))),
});
