import { formatStatements } from "@prddd/contract/js";
import { TaskId, Trace, TraceShared } from "@prddd/contract";
import { Manifest } from "@prddd/contract";
import type { Note, TraceTask } from "@prddd/contract";
import type { DerivedTask } from "@prddd/core/derive";
import { formatLanding } from "@prddd/core/schedule";
import { stacksOf } from "@prddd/core/stacks";
import { statusTreeOf } from "@prddd/core/status-tree";
import {
  Array,
  Console,
  Effect,
  Equal,
  FileSystem,
  HashMap,
  Layer,
  Match,
  Option,
  Path,
  Predicate,
  Record,
  Ref,
  Schema,
  String,
  Struct,
} from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { replaceFile } from "../atomic-write.ts";
import { buildTrace, noStoredUsage, storedUsage } from "../api.ts";
import { storedNotes } from "../load-trace.ts";
import { layer as gitLayer } from "../git-live.ts";
import { MainCheckout } from "../main-checkout.ts";
import { lineOfTask, withStackHeaders } from "../print-stack.ts";
import { TraceStore } from "../trace-store.ts";
import { CAIRN_DIRECTORY, loadManifest } from "../workspace.ts";

import { errorOf, runOperation } from "../operations/run.ts";
import { privateStatusOperation, statusOperationFor } from "../operations/status.ts";
import { reportOperationError } from "../operations/cli.ts";

const MANIFEST_FILE = "manifest.json";

/** The width oxfmt breaks a line at. */
const WIDTH = 100;

const quote = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const Properties = Schema.Record(Schema.String, Schema.Unknown);
const decodeDocument = Schema.decodeUnknownSync(Schema.fromJsonString(Properties));
const isProperties = Schema.is(Properties);
const isTasks = Schema.is(Schema.Array(Properties));
const ManifestJson = Schema.fromJsonString(Manifest);

const indentOf = (depth: number) => String.repeat(2 * depth)(" ");

const isScalar = (value: unknown): boolean => !Predicate.isObject(value);

/**
 * JSON as oxfmt prints it: an object is always one property per line, an array of scalars stays on
 * one line while the line fits in 100 columns, and any other array is one item per line. `lead` is
 * the text before the value on its line and `tail` how many characters a comma may add after it.
 */
const formatJson = (value: unknown, depth: number, lead: string, tail: number): string => {
  const inner = indentOf(depth + 1);
  const expanded = (open: string, close: string, items: ReadonlyArray<string>) =>
    `${open}\n${Array.join(items, ",\n")}\n${indentOf(depth)}${close}`;
  return Match.value(value).pipe(
    Match.when(Array.isArray, (items: ReadonlyArray<unknown>) => {
      const inline = `[${Array.join(
        Array.map(items, (item) => quote(item)),
        ", ",
      )}]`;
      return Array.isReadonlyArrayEmpty(items)
        ? "[]"
        : Array.every(items, isScalar) && lead.length + inline.length + tail <= WIDTH
          ? inline
          : expanded(
              "[",
              "]",
              Array.map(
                items,
                (item, at) =>
                  `${inner}${formatJson(item, depth + 1, inner, at < items.length - 1 ? 1 : 0)}`,
              ),
            );
    }),
    Match.when(isProperties, (object) => {
      const entries = Record.toEntries(object);
      return Array.isReadonlyArrayEmpty(entries)
        ? "{}"
        : expanded(
            "{",
            "}",
            Array.map(entries, ([key, item], at) => {
              const head = `${inner}${quote(key)}: `;
              return `${head}${formatJson(item, depth + 1, head, at < entries.length - 1 ? 1 : 0)}`;
            }),
          );
    }),
    Match.orElse(() => quote(value)),
  );
};

const shasOf = <S extends string>(commits: ReadonlyArray<{ readonly sha: S }>): ReadonlyArray<S> =>
  Array.map(commits, ({ sha }) => sha);

/** Whether the manifest's snapshot of a task, its status and commits, is not what git and the events derive. */
const isStale = (snapshot: Manifest["tasks"][number], derived: DerivedTask) =>
  snapshot.status !== derived.status || !Equal.equals(snapshot.commits, shasOf(derived.commits));

/**
 * `manifest.json` with each task's `status` and `commits` set to the derived ones, every other
 * byte of its content and its key order kept, printed as oxfmt prints it.
 */
export const snapshotText = (raw: string, tasks: ReadonlyArray<DerivedTask>): string => {
  const derived = Record.fromIterableBy(tasks, (task) => task.id);
  const document = decodeDocument(raw);
  const patched = Record.map(document, (value, key) =>
    key === "tasks" && isTasks(value)
      ? Array.map(value, (task) =>
          Option.match(
            Option.flatMap(Option.liftPredicate(task["id"], Schema.is(TaskId)), (id) =>
              Record.get(derived, id),
            ),
            {
              onNone: () => task,
              onSome: (fresh) => ({
                ...task,
                commits: shasOf(fresh.commits),
                status: fresh.status,
              }),
            },
          ),
        )
      : value,
  );
  return `${formatJson(patched, 0, "", 0)}\n`;
};

/**
 * Writes the derived status and commits into `manifest.json` in the main checkout when they differ
 * from its snapshot, and says so. A manifest that already matches is not touched. `manifest` is
 * the one `tasks` were derived from: a file that no longer holds it, because another refresh or a
 * plan wrote it since, is left alone, and so is one that changes again before the rename.
 */
export const refreshSnapshot = Effect.fn("status.refreshSnapshot")(function* (
  manifest: Manifest,
  tasks: ReadonlyArray<DerivedTask>,
) {
  const stale = Array.filter(manifest.tasks, (snapshot) =>
    Array.some(tasks, (task) => task.id === snapshot.id && isStale(snapshot, task)),
  );
  if (Array.isReadonlyArrayEmpty(stale)) {
    return false;
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* (yield* MainCheckout).root;
  const file = path.join(root, CAIRN_DIRECTORY, MANIFEST_FILE);
  const raw = yield* fs.readFileString(file);
  const current = yield* Schema.decodeEffect(ManifestJson)(raw).pipe(Effect.option);
  if (!Option.exists(current, (read) => Equal.equals(read, manifest))) {
    return false;
  }
  const renamed = yield* Ref.make(false);
  yield* replaceFile(file, snapshotText(raw, tasks), (_staged, rename) =>
    fs
      .readFileString(file)
      .pipe(
        Effect.flatMap((now) =>
          now === raw ? rename.pipe(Effect.andThen(Ref.set(renamed, true))) : Effect.void,
        ),
      ),
  );
  return yield* Ref.get(renamed);
});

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

/**
 * The landing order as `prd status` prints it. The schedule numbers stacks as the plan diagram does,
 * by root id; `prd status` numbers them in the order it prints them, so each number is translated
 * through the stack's root.
 */
const landingLines = (trace: TraceShared): ReadonlyArray<string> => {
  const shown = HashMap.fromIterable(
    Array.map(statusTreeOf(trace), ({ stack, task }) => [task.id, stack] as const),
  );
  const numbers = HashMap.fromIterable(
    Array.map(
      stacksOf(trace.tasks),
      ({ number, root }) =>
        [number, Option.getOrElse(HashMap.get(shown, root), () => number)] as const,
    ),
  );
  const shownAs = (number: number) => Option.getOrElse(HashMap.get(numbers, number), () => number);
  return Array.map(trace.schedule.landing, (order) =>
    formatLanding(
      Struct.assign(order, { first: shownAs(order.first), second: shownAs(order.second) }),
    ),
  );
};

/**
 * The text of `prd status`: each stack as a tree, then the order conflicting stacks land in
 * (`land stack 12 before stack 9 (shares packages/core/src/lint.ts)`), then one line per warning.
 */
export const statusLines = (trace: TraceShared): ReadonlyArray<string> =>
  Array.flatten([
    withStackHeaders(statusTreeOf(trace), ({ task, depth }) =>
      lineOfTask(
        Struct.assign(task, { commits: shasOf(task.commits), humanGate: task.gate }),
        depth,
        {
          branch: true,
          note: () => readinessOf(task),
        },
      ),
    ),
    landingLines(trace),
    Array.map(trace.warnings, (warning) => `warning: ${warning.message}`),
  ]);

export class StatusTaskError extends Schema.TaggedError<
  StatusTaskError,
  { readonly brand: unique symbol }
>()("StatusTaskError", {
  message: Schema.String,
}) {}

/**
 * `prd status`: each stack as a tree, one line per task with its status, branch, model and gate,
 * then the warnings; or with `json` the Trace. Both bring the manifest's snapshot up to date.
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
  yield* refreshSnapshot(built.input.manifest, trace.tasks);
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
    const row = Struct.assign(task, { commits: shasOf(task.commits), humanGate: task.gate });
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
      // An unknown --task fails before the operation reports any interrupted operation, and the
      // operation still derives every task, so the snapshot below refreshes them all. A manifest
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
      yield* printStatus(trace, {
        json: json ? Option.some(encoded()) : Option.none(),
        task,
      });
      // The manifest read before the operation: one written since is not overwritten.
      return yield* Option.match(planned, {
        onNone: () => Effect.void,
        onSome: (manifest) => Effect.asVoid(refreshSnapshot(manifest, trace.tasks)),
      });
    }),
).pipe(Command.withDescription("Print each stack with its tasks' status, then the warnings"));
