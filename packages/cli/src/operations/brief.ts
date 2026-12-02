import { operations } from "@prddd/contract";
import { briefTasksOf } from "@prddd/core/brief";
import { briefDataOf, briefMarkdownOf } from "@prddd/core/brief-format";
import { indexOf } from "@prddd/core/relation-index";
import { Array, Effect, Option, Schema, String, Struct } from "effect";
import { buildTrace } from "../api.ts";
import { loadBrief } from "../workspace.ts";

/** The base of the viewer links when the input names none: `prd serve`'s default. */
const DEFAULT_BASE = "http://localhost:4310";

/** The line `prd brief` prints on standard error for a task the manifest does not have. */
const unknownLine = (id: string) => `Unknown task ${id}: .cairn/manifest.json has no such task.`;

/** Task IDs the manifest does not have, one line of `message` each. */
class UnknownBriefTask extends Schema.TaggedError<
  UnknownBriefTask,
  { readonly brand: unique symbol }
>()("UnknownBriefTask", { tasks: Schema.NonEmptyArray(Schema.String) }) {
  override get message() {
    return Array.join(Array.map(this.tasks, unknownLine), "\n");
  }
  operationError() {
    return {
      code: "unknown-task",
      hint: "Run prd status to list the plan's tasks.",
      field: "tasks",
    };
  }
}

/**
 * `prd brief` (see `spec.cli.prd-brief`): the plan's part for the named tasks, in build order with
 * landed tasks left out, then the text of `.cairn/brief.md`. It reads the trace the way
 * `prd status --json` builds it, without the notes, and writes nothing. When every named task has
 * landed it returns no tasks and no markdown.
 */
export const briefOperation = Struct.assign(operations.brief, {
  run: Effect.fn("briefOperation")(function* ({ base, tasks }: typeof operations.brief.input.Type) {
    const { trace: traceOf } = yield* buildTrace(Effect.succeed([]));
    const trace = traceOf();
    const { tasks: chosen, unknown } = briefTasksOf(trace, indexOf({ trace }), tasks);
    // An unknown ID is the answer before the steps are read: an unreadable file does not hide it.
    if (Array.isReadonlyArrayNonEmpty(unknown))
      return yield* new UnknownBriefTask({ tasks: unknown });
    const stepsFile = yield* loadBrief;
    const steps = Option.getOrNull(stepsFile);
    const options = {
      base: Option.getOrElse(Option.fromNullOr(base), () => DEFAULT_BASE),
      specLines: Array.length(Array.fromIterable(String.linesIterator(trace.spec.markdown))),
    };
    const data = briefDataOf(trace, chosen, options);
    return {
      tasks: data,
      steps,
      markdown: Array.isReadonlyArrayEmpty(data) ? "" : briefMarkdownOf(data, steps),
    };
  }),
});
