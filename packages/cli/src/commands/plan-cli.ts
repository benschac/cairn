import { AskedSpecReview, TerminalTaskReview } from "../operations/plan-state.ts";
import {
  ContinueInput,
  OperationError,
  PlanResult,
  PrdSectionId,
  operations,
  type Operation,
  type Operational,
} from "@prddd/contract";
import { Array, Console, Effect, FileSystem, Record, Ref, Schema, Struct } from "effect";
import { TerminalCapabilities } from "effect/cli";
import { readDraftAnswer } from "../ask-statements.ts";
import { reportOperationError } from "../operations/cli.ts";
import {
  PlanTerminalOutput,
  livePlanAcceptOperation,
  livePlanContinueOperation,
  livePlanOperation,
} from "../operations/plan.ts";
import { runOperation } from "../operations/run.ts";
import {
  DRAFT_QUESTION,
  WRITE_QUESTION,
  checkPlanTargets,
  planDraftWarnings,
  recordTerminalPlanning,
  reply,
  type PlanOptions,
} from "./plan.ts";

interface Mode {
  readonly json: boolean;
  readonly decision: string | undefined;
  readonly answer: "yes" | "no" | undefined;
  readonly answers: string | undefined;
}

const answersOf = Effect.fn("planCli.answers")(function* (
  review: Extract<PlanResult, { kind: "needs-decision" }>,
  yes: boolean,
) {
  const answers: Record<string, ContinueInput["answers"][keyof ContinueInput["answers"]]> = {};
  if (review.review.checkpoint !== "statements") {
    const word = yield* reply(
      review.review.checkpoint === "spec" ? DRAFT_QUESTION : WRITE_QUESTION,
      yes,
    );
    return {
      decision: review.decision,
      answer: Array.contains(["y", "yes"], word) ? "yes" : "no",
      answers,
    };
  }
  const { canPrompt } = yield* TerminalCapabilities.TerminalCapabilities;
  let asking = canPrompt && !yes;
  let previous = "";
  // loop: a closed terminal skips all remaining drafts.
  for (const draft of review.review.drafts) {
    if (!asking) {
      answers[draft.id] = "skip";
      continue;
    }
    if (previous !== draft.section) yield* Console.log(draft.section);
    previous = draft.section;
    yield* Console.log(`  ${draft.text}`);
    const prompt = yield* readDraftAnswer();
    if (prompt.value === "closed") asking = false;
    const answer = prompt.context.answer;
    const { _tag: kind } = answer;
    answers[draft.id] = kind === "rewrite" ? { rewrite: answer.text } : kind;
  }
  return { decision: review.decision, answer: null, answers };
});
const render = <S extends Schema.Top>(schema: S, value: S["Type"]) =>
  Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(Effect.andThen(Console.log));
type Runnable<O extends Operation, R> = O & {
  readonly run: (input: O["input"]["Type"]) => Effect.Effect<O["output"]["Type"], Operational, R>;
};
/** The three operations the terminal loop calls: the live ones, or a fixture's with its own Planner. */
export interface PlanOperations<R> {
  readonly plan: Runnable<(typeof operations)["plan"], R>;
  readonly continue: Runnable<(typeof operations)["plan-continue"], R>;
  readonly accept: Runnable<(typeof operations)["plan-accept"], R>;
}
/** The loop `prd plan` runs over `ops`: it asks each decision's question and continues it. */
export const planLoop = <Services>(ops: PlanOperations<Services>) =>
  Effect.fn("planCli")(function* (options: PlanOptions, mode: Mode) {
    const terminal = yield* Console.Console;
    // Progress is for a caller reading JSON; the terminal prints what `prd plan` always printed.
    const progress = mode.json ? Console.error : () => Effect.void;
    const taskAnswer = yield* Ref.make<"yes" | "no" | "statements" | null>(null);
    const run = <A, R>(action: Effect.Effect<A, OperationError, R>) =>
      (mode.json || options.yes
        ? action
        : Effect.provideService(action, TerminalTaskReview, taskAnswer)
      ).pipe(
        (step) => (mode.json ? step : Effect.provideService(step, PlanTerminalOutput, terminal)),
        Effect.provideService(
          Console.Console,
          mode.json
            ? Struct.assign(terminal, {
                log: (...args: ReadonlyArray<unknown>) => terminal.error(...args),
              })
            : terminal,
        ),
        Effect.tapError((error) =>
          mode.json ? render(OperationError, error).pipe(Effect.orDie) : Effect.void,
        ),
        reportOperationError,
      );
    const invalid = (
      message: string,
      hint = "Supply --continue and exactly one of --answer or --answers.",
    ) =>
      run(
        Effect.fail({
          code: "invalid-input",
          message,
          hint,
          field: null,
          changed: [],
        }),
      );
    if (mode.decision === undefined && (mode.answer !== undefined || mode.answers !== undefined))
      return yield* invalid("A continuation answer requires --continue.");
    if (
      mode.decision !== undefined &&
      ((mode.answer === undefined) === (mode.answers === undefined) ||
        options.accept !== undefined ||
        options.spec ||
        options.respec ||
        options.dryRun === true ||
        options.yes ||
        Array.isReadonlyArrayNonEmpty(options.part ?? []) ||
        options.planner?.model !== undefined ||
        options.planner?.provider !== undefined ||
        options.planner?.source !== undefined)
    )
      return yield* invalid("A continuation uses its stored planning options and one answer.");
    if (options.accept !== undefined) {
      if (
        options.dryRun === true ||
        options.spec ||
        options.respec ||
        Array.isReadonlyArrayNonEmpty(options.part ?? [])
      )
        return yield* invalid(
          "--accept applies only to the selected spec section.",
          "Run plan --accept <section> on its own.",
        );
      const result = yield* run(runOperation(ops.accept, { section: options.accept }, progress));
      if (mode.json) yield* render(operations["plan-accept"].output, result);
      return yield* Effect.void;
    }
    if (Array.some(options.part ?? [], (id) => !Schema.is(PrdSectionId)(id))) {
      yield* checkPlanTargets(options).pipe(
        Effect.catch((error) => invalid(error.message, "Name a PRD heading or list item.")),
      );
    }
    const raw = {
      part: options.part ?? [],
      stopAfter: options.spec ? "spec" : null,
      dryRun: options.dryRun ?? false,
      respec: options.respec,
      model: options.planner?.model ?? null,
      source: options.planner?.source ?? null,
      provider: options.planner?.provider ?? null,
    };
    const answers =
      mode.answers === undefined
        ? {}
        : yield* (yield* FileSystem.FileSystem).readFileString(mode.answers).pipe(
            Effect.flatMap(
              Schema.decodeEffect(Schema.fromJsonString(ContinueInput.fields.answers)),
            ),
            Effect.catch(() => invalid("Could not read the statement answers as a JSON object.")),
          );
    let result =
      mode.decision === undefined
        ? yield* run(runOperation(ops.plan, raw, progress))
        : yield* run(
            runOperation(
              ops.continue,
              {
                decision: mode.decision,
                answers,
                answer: mode.answer ?? null,
              },
              progress,
            ),
          );
    if (mode.json) {
      yield* render(PlanResult, result);
      return yield* Effect.void;
    }
    let declinedTasks = false;
    // loop: every answer can produce another persisted decision.
    while (result.kind === "needs-decision") {
      const task = yield* Ref.getAndSet(taskAnswer, null);
      const input =
        task === null
          ? yield* answersOf(result, options.yes)
          : { decision: result.decision, answer: task === "statements" ? null : task, answers: {} };
      declinedTasks = result.checkpoint === "tasks" && input.answer === "no";
      const continued = runOperation(ops.continue, input, progress);
      // Only a spec question this loop showed a person can have waited while they edited spec.md.
      result = yield* run(
        result.checkpoint === "spec" && task === null && !options.yes
          ? Effect.provideService(continued, AskedSpecReview, result.decision)
          : continued,
      );
    }
    if (result.kind === "done")
      yield* Effect.forEach(result.warnings, (warning) => Console.log(warning), { discard: true });
    if (result.kind === "stopped") {
      // A declined task review prints nothing: the question it answered says what was not written.
      const declined = declinedTasks || (yield* Ref.get(taskAnswer)) === "no";
      if (!declined) yield* Console.log(result.message);
      // The warning is advice; a PRD the run could not read has already failed it.
      const warnings = yield* planDraftWarnings(options).pipe(Effect.orElseSucceed(() => []));
      yield* Effect.forEach(warnings, (warning) => Console.log(warning), { discard: true });
    }
    return yield* Effect.void;
  });
// Built on each call: plan.ts imports this module, so the live operations are not yet defined
// while it loads.
const runPlanCliSteps = (options: PlanOptions, mode: Mode) =>
  planLoop({
    plan: livePlanOperation,
    continue: livePlanContinueOperation,
    accept: livePlanAcceptOperation,
  })(options, mode);

export const runPlanCli = (options: PlanOptions, mode: Mode) => {
  const steps = runPlanCliSteps(options, mode);
  return mode.json || mode.decision !== undefined ? steps : recordTerminalPlanning(options, steps);
};
