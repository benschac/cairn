import { operations, type Config } from "@prddd/contract";
import { Array, Effect, Layer, Option, Ref, Struct } from "effect";
import { judgePlan } from "../commands/judge.ts";
import { JUDGING_SKIPPED, judgingSkipped } from "../commands/plan.ts";
import { ExampleStore } from "../examples.ts";
import { Judge } from "../judge.ts";
import { RunLog } from "../run-log.ts";
import { loadConfig } from "../workspace.ts";
import { OperationContext } from "./run.ts";
import { ToolFailure, toolFailure } from "./tool-error.ts";

/**
 * A run log that keeps nothing and reports each model call the judge records as progress, so a
 * judge that runs for minutes is not silent. The judge records a call for every try it makes.
 */
const callProgress = Layer.effect(
  RunLog,
  Effect.gen(function* () {
    const { progress } = yield* OperationContext;
    const calls = yield* Ref.make(0);
    return RunLog.of({
      directory: "",
      entries: Effect.succeed([]),
      next: Ref.updateAndGet(calls, (count) => count + 1),
      record: (entry) =>
        entry.kind === "call"
          ? progress(
              `Asked the judge about ${Option.getOrElse(Option.fromUndefinedOr(entry.target), () => "the plan")}.`,
            )
          : Effect.void,
      run: "",
      saved: () => Effect.void,
    });
  }),
);

export const judgeOperation = Struct.assign(operations.judge, {
  run: Effect.fn("judge.operation")(
    function* (input: typeof operations.judge.input.Type) {
      const judge = yield* Effect.serviceOption(Judge);
      if (Option.isNone(judge)) {
        const { progress } = yield* OperationContext;
        const notice = yield* loadConfig.pipe(
          Effect.map(judgingSkipped),
          Effect.orElseSucceed(() => JUDGING_SKIPPED),
        );
        yield* progress(notice);
        return { judgments: [], flags: 0 };
      }
      const { judgments } = yield* judgePlan(input).pipe(
        Effect.provideService(Judge, judge.value),
        Effect.provide(Layer.mergeAll(callProgress, ExampleStore.inOperation)),
      );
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
