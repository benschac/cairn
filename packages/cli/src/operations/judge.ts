import { operations, type Config } from "@prddd/contract";
import { Array, Effect, Layer, Option, Struct } from "effect";
import { judgePlan } from "../commands/judge.ts";
import { JUDGING_SKIPPED } from "../commands/plan.ts";
import { Judge } from "../judge.ts";
import { loadConfig } from "../workspace.ts";
import { OperationContext } from "./run.ts";
import { ToolFailure, toolFailure } from "./tool-error.ts";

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
/**
 * The judge of `config`. Building it fails only on a key variable that is not set, with a message
 * this program wrote naming the variable, so that message is kept, unlike a provider's.
 */
const configuredJudge = (config: Config) =>
  Judge.whenConfigured(config).pipe(
    Layer.catchTag("JudgeError", (error) =>
      Layer.effectDiscard(
        Effect.fail(
          new ToolFailure({
            code: "judge-failed",
            detail: error.message,
            hint: "Check the judge configuration.",
          }),
        ),
      ),
    ),
  );
export const liveJudgeOperation = Struct.assign(judgeOperation, {
  run: (input: typeof operations.judge.input.Type) =>
    Effect.flatMap(loadConfig, (config) =>
      judgeOperation.run(input).pipe(Effect.provide(configuredJudge(config))),
    ).pipe(Effect.mapError(toolFailure("judge-failed", "Check the judge configuration."))),
});
