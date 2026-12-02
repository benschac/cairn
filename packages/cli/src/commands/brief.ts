import { operations } from "@prddd/contract";
import type { OperationError } from "@prddd/contract";
import { Console, Effect, Option, Schema, Stdio, Stream, String } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { briefOperation } from "../operations/brief.ts";
import { reportOperationErrorAs, withHint } from "../operations/cli.ts";
import { gitOfCheckout } from "../operations/link.ts";
import { errorOf, runOperation } from "../operations/run.ts";
import { DEFAULT_BASE } from "./link.ts";

const encodeBrief = Schema.encodeEffect(Schema.fromJsonString(operations.brief.output));

/** What a command prints on standard error: an unknown task is its line alone, as the spec says. */
const render = (error: OperationError) =>
  error.code === "unknown-task" ? error.message : withHint(error);

/**
 * `prd brief <task>...` (see `spec.cli.prd-brief`): prints the prompt an agent starts from. The
 * markdown goes to standard output as `brief` returns it, so it ends with the bytes of
 * `.cairn/brief.md`; with no steps the plan's part ends in a trailer line, and one newline is
 * added, as every command's output ends in one. With `--json` it prints what the `brief`
 * operation returns. An unknown task prints its line on standard error,
 * once per ID, and exits 1. A brief of tasks that have all landed says so and exits 0.
 */
export const briefCommand = Command.make(
  "brief",
  {
    tasks: Argument.String("task").pipe(
      Argument.withDescription(
        "A task ID, such as t283. One task that starts a stack means the whole stack",
      ),
      Argument.atLeast(1),
    ),
    base: Flag.String("base").pipe(
      Flag.withDescription(
        `The viewer origin (default ${DEFAULT_BASE}). An empty value prints the path alone.`,
      ),
      Flag.optional,
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the tasks, the steps and the markdown as JSON"),
      Flag.withDefault(false),
    ),
  },
  ({ base, json, tasks }) =>
    Effect.gen(function* () {
      const result = yield* runOperation(briefOperation, {
        tasks,
        base: Option.getOrNull(base),
      }).pipe(
        Effect.provide(gitOfCheckout),
        Effect.catchTag("NotARepository", (error) => Effect.fail(errorOf(error, []))),
        reportOperationErrorAs(render),
      );
      if (json) return yield* Effect.andThen(encodeBrief(result), Console.log);
      if (String.isEmpty(result.markdown))
        return yield* Console.log("Every task named has landed.");
      // `Console.log` would add a newline to a brief.md that has none, so the markdown is written
      // to standard output as it is.
      const stdio = yield* Stdio.Stdio;
      const text = Option.match(Option.fromNullOr(result.steps), {
        onNone: () => `${result.markdown}\n`,
        onSome: () => result.markdown,
      });
      return yield* Stream.run(Stream.make(text), stdio.stdout());
    }),
).pipe(Command.withDescription("Print the prompt an agent starts the named tasks from"));
