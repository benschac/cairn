import { formatStatements } from "@prddd/contract/js";
import { Trace, TraceShared } from "@prddd/contract";
import type { Note, TraceTask } from "@prddd/contract";
import type { DerivedTask } from "@prddd/core/derive";
import { statusTreeOf } from "@prddd/core/status-tree";
import { Array, Console, Effect, Layer, Option, Schema, String, Struct } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { buildTrace, noStoredUsage, storedUsage } from "../api.ts";
import { storedNotes } from "../load-trace.ts";
import { layer as gitLayer } from "../git-live.ts";
import { MainCheckout } from "../main-checkout.ts";
import { lineOfTask, withStackHeaders } from "../print-stack.ts";
import { TraceStore } from "../trace-store.ts";
import { loadManifest } from "../workspace.ts";

import { errorOf, runOperation } from "../operations/run.ts";
import { privateStatusOperation, statusOperationFor } from "../operations/status.ts";
import { reportOperationError } from "../operations/cli.ts";

/**
 * What the relation index says of a task (see `spec.status.answers-from-the-index`): `can start`,
 * or `waits on t94, t95` for an unfinished task with unfinished needs; nothing otherwise.
 */
const readinessOf = (task: Pick<TraceTask, "canStart" | "waitsOn">): Option.Option<string> =>
  task.canStart
    ? Option.some("can start")
    : Array.match(task.waitsOn, {
        onEmpty: Option.none,
        onNonEmpty: (ids) => Option.some(`waits on ${Array.join(ids, ", ")}`),
      });

/** The Trace as JSON, without its private fields: what `prd status --json` prints. */
const encodeShared = Schema.encodeSync(Schema.fromJsonString(TraceShared, { space: 2 }));

/** The Trace as JSON with the private fields, for the person's own use: `prd status --json --private`. */
const encodePrivate = Schema.encodeSync(Schema.fromJsonString(Trace, { space: 2 }));

/** The text of `prd status`: each stack as a tree, then one line per warning. */
export const statusLines = (trace: TraceShared): ReadonlyArray<string> =>
  Array.appendAll(
    withStackHeaders(statusTreeOf(trace), ({ task, depth }) =>
      lineOfTask(Struct.assign(task, { humanGate: task.gate }), depth, {
        branch: true,
        note: () => readinessOf(task),
      }),
    ),
    Array.map(trace.warnings, (warning) => `warning: ${warning.message}`),
  );

export class StatusTaskError extends Schema.TaggedError<
  StatusTaskError,
  { readonly brand: unique symbol }
>()("StatusTaskError", {
  message: Schema.String,
}) {}

/**
 * `prd status`: each stack as a tree, one line per task with its status, branch, model and gate,
 * then the warnings; or with `json` the Trace. It reads and prints: the status and commits are
 * derived every time and written nowhere.
 */
export const status = Effect.fn("status")(function* (options: {
  readonly json: boolean;
  readonly private?: boolean;
  readonly task?: string | undefined;
}) {
  const task = Option.fromUndefinedOr(options.task);
  if (options.json && Option.isSome(task)) {
    return yield* new StatusTaskError({
      message: "Choose --task for the task report or --json for the full trace.",
    });
  }
  // The JSON is the Trace the server serves, notes and all. The tree shows no notes, so only the
  // JSON opens cairn.db, and a database that cannot be read does not stop the tree.
  // A note row that does not decode fails the JSON with `NoteUnreadable`, as it fails the route.
  const built = yield* buildTrace(
    options.json
      ? storedNotes.pipe(Effect.provide(TraceStore.layer))
      : Effect.succeed<ReadonlyArray<Note>>([]),
    options.json
      ? Effect.asSome(storedUsage).pipe(Effect.provide(TraceStore.layer))
      : noStoredUsage,
  );
  const trace = built.trace();
  yield* printStatus(trace, {
    json: options.json
      ? Option.some(options.private === true ? encodePrivate(trace) : encodeShared(trace))
      : Option.none(),
    task,
  });
  return trace;
});

/** The task `--task` names, failing when the manifest has none by that id; none without the flag. */
const selectedTask = (trace: TraceShared, task: Option.Option<string>) =>
  Option.match(task, {
    onNone: () => Effect.succeed(Option.none<TraceShared["tasks"][number]>()),
    onSome: (id) =>
      Option.match(
        Array.findFirst(trace.tasks, (candidate) => candidate.id === id),
        {
          onNone: () =>
            Effect.fail(new StatusTaskError({ message: `${id} is not a task in the manifest` })),
          onSome: (found) => Effect.succeedSome(found),
        },
      ),
  });

const printStatus = Effect.fn("status.print")(function* (
  trace: TraceShared,
  options: { readonly json: Option.Option<string>; readonly task: Option.Option<string> },
) {
  const selected = yield* selectedTask(trace, options.task);
  if (Option.isSome(options.json)) {
    return yield* Console.log(options.json.value);
  }
  if (Option.isSome(selected)) {
    const task = selected.value;
    const row = Struct.assign(task, { humanGate: task.gate });
    yield* Console.log(lineOfTask(row, 0, { branch: true, note: () => readinessOf(task) }));
    const block = formatStatements(task, trace, { order: "document" });
    if (String.isNonEmpty(block)) yield* Console.log(block);
    // The operation reports each interrupted operation once, so the task view shows them too.
    yield* Effect.forEach(
      Array.filter(trace.warnings, (warning) => warning.kind === "interrupted-operation"),
      (warning) => Console.log(`warning: ${warning.message}`),
      { discard: true },
    );
    return yield* Effect.void;
  }
  return yield* Effect.forEach(statusLines(trace), (line) => Console.log(line), { discard: true });
});

export const statusCommand = Command.make(
  "status",
  {
    selected: Argument.String("task-id").pipe(Argument.optional),
    task: Flag.String("task").pipe(
      Flag.withDescription("Show one task and its done-when statements"),
      Flag.optional,
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the Trace the server serves as JSON"),
      Flag.withDefault(false),
    ),
    private: Flag.Boolean("private").pipe(
      Flag.withDescription(
        "With --json, include the private fields: the account's allowance use and each task's allowance shares and allocated fee",
      ),
      Flag.withDefault(false),
    ),
  },
  ({ json, selected, task, private: includePrivate }) =>
    Effect.gen(function* () {
      if (includePrivate && !json) {
        return yield* new StatusTaskError({ message: "--private needs --json." });
      }
      if (Option.isSome(task) && (json || Option.isSome(selected))) {
        return yield* new StatusTaskError({
          message: "Choose --task for the task report or use the positional task with --json.",
        });
      }
      // An unknown --task fails before the operation reports any interrupted operation. A manifest
      // that cannot be read is the operation's to report, with its recovery hint.
      const planned = yield* Effect.option(loadManifest);
      if (
        Option.isSome(task) &&
        Option.isSome(planned) &&
        !Array.some(planned.value.tasks, (item) => item.id === task.value)
      ) {
        return yield* new StatusTaskError({
          message: `${task.value} is not a task in the manifest`,
        });
      }
      const input = { task: Option.getOrNull(selected) };
      const git = Layer.unwrap(
        Effect.gen(function* () {
          const root = yield* (yield* MainCheckout).root.pipe(
            Effect.mapError((error) => errorOf(error, [])),
          );
          return gitLayer(root);
        }),
      );
      // The trace as the person asked for it: `--private` keeps the private fields, the rest do not.
      const { encoded, trace } = yield* includePrivate
        ? runOperation(privateStatusOperation, input).pipe(
            Effect.provide(git),
            reportOperationError,
            Effect.map((result) => ({
              encoded: () => encodePrivate(result.trace),
              trace: result.trace,
            })),
          )
        : runOperation(statusOperationFor(json), input).pipe(
            Effect.provide(git),
            reportOperationError,
            Effect.map((result) => ({
              encoded: () => encodeShared(result.trace),
              trace: result.trace,
            })),
          );
      return yield* printStatus(trace, {
        json: json ? Option.some(encoded()) : Option.none(),
        task,
      });
    }),
).pipe(Command.withDescription("Print each stack with its tasks' status, then the warnings"));
