import { randomUUID } from "node:crypto";
import type { Operation, Operational, OperationError } from "@prddd/contract";
import {
  Array,
  Cause,
  Context,
  DateTime,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Ref,
  Schema,
  SchemaIssue,
} from "effect";

import { MainCheckout } from "../main-checkout.ts";
import { migrations, sqliteClient } from "../trace-store.ts";
import { WriteLog } from "../write-log.ts";
import { checkedEntry, checkDatabasePaths } from "./paths.ts";
import { makeJournal } from "./journal.ts";

type Progress = (message: string, done?: number, total?: number) => Effect.Effect<void>;

export class OperationContext extends Context.Service<
  OperationContext,
  {
    readonly progress: Progress;
    readonly interruptedWarnings: Effect.Effect<ReadonlyArray<string>>;
  }
>()("@prddd/cli/OperationContext") {}

const failure = (
  code: string,
  message: string,
  hint: string,
  field: string | null = null,
): OperationError => ({ code, message, hint, field, changed: [] });
const internal = () =>
  failure("internal", "The operation could not finish.", "Check the repository and retry.");
export const errorOf = (error: Operational, changed: ReadonlyArray<string>): OperationError => ({
  ...error.operationError(),
  message: error.message,
  changed,
});

const safeIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) =>
    Predicate.isTagged(issue, "UnexpectedKey") ? "Unexpected field." : "Invalid input.",
  checkHook: () => "Invalid input.",
});
const invalidInput = (error: Schema.SchemaError) => {
  const first = Array.head(safeIssues(error.issue).issues);
  return Option.match(first, {
    onNone: () => failure("invalid-input", "Invalid input.", "Check the operation input."),
    onSome: (issue) =>
      failure(
        "invalid-input",
        "Invalid input.",
        "Check the operation input.",
        issue.message === "Unexpected field."
          ? null
          : Option.match(Option.fromNullishOr(issue.path), {
              onNone: () => null,
              onSome: (path) =>
                Array.join(
                  Array.map(path, (segment) =>
                    (Predicate.isPropertyKey(segment) ? segment : segment.key).toString(),
                  ),
                  ".",
                ),
            }),
      ),
  });
};

export const runOperation = <I extends Schema.Top, O extends Schema.Top, R>(
  op: Operation<I, O> & {
    readonly run: (input: I["Type"]) => Effect.Effect<O["Type"], Operational, R>;
  },
  rawInput: unknown,
  progress: Progress = () => Effect.void,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const input = yield* Schema.decodeUnknownEffect(op.input)(rawInput, {
        onExcessProperty: "error",
      }).pipe(Effect.mapError(invalidInput));
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* (yield* MainCheckout).root.pipe(
        Effect.mapError((error) =>
          failure("not-a-repository", error.message, "Run the command in a git checkout."),
        ),
      );
      const directory = path.join(root, ".cairn");
      const exists = checkedEntry(root, ".cairn", "Directory").pipe(Effect.mapError(internal));
      const initialized = yield* exists;
      if (!initialized && op.name !== "init")
        return yield* Effect.fail(
          failure("not-initialized", "The repository has no .cairn directory.", "Call init first."),
        );
      const changed = yield* Ref.make<ReadonlyArray<string>>([]);
      const now = yield* DateTime.now;
      const started = DateTime.formatIso(now);
      const scope = yield* Effect.scope;
      const id = randomUUID();
      const open = yield* Effect.cached(
        Effect.gen(function* () {
          yield* checkDatabasePaths(root).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          );
          const sql = yield* Layer.buildWithScope(
            migrations.pipe(Layer.provideMerge(sqliteClient(path.join(directory, "cairn.db")))),
            scope,
          );
          return yield* makeJournal(id, op.name, started, root).pipe(
            Effect.provideContext(
              sql.pipe(Context.add(FileSystem.FileSystem, fs), Context.add(Path.Path, path)),
            ),
          );
        }).pipe(Effect.orDie),
      );
      const staged = (file: string, device: string, inode: string) =>
        Effect.flatMap(open, (journal) => journal.staged(file, device, inode));
      const publish: (typeof WriteLog)["Service"]["publish"] = (file, device, inode, rename) =>
        Effect.gen(function* () {
          const journal = yield* open;
          const published = rename.pipe(
            Effect.andThen(
              Ref.update(changed, (files) =>
                Array.contains(files, file) ? files : Array.append(files, file),
              ),
            ),
          );
          yield* journal.publish(file, device, inode, published);
        });
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          if (initialized) yield* open;
          const result = yield* Effect.exit(
            restore(
              op.run(input).pipe(
                Effect.provideService(WriteLog, WriteLog.of({ root, changed, staged, publish })),
                Effect.provideService(
                  OperationContext,
                  OperationContext.of({
                    progress,
                    interruptedWarnings:
                      op.name === "status"
                        ? Effect.flatMap(open, (j) => j.warnings)
                        : Effect.succeed([]),
                  }),
                ),
              ),
            ),
          );
          if (initialized || (yield* exists)) {
            const journal = yield* open;
            yield* journal.finish(
              Exit.isSuccess(result)
                ? "ok"
                : Cause.hasInterruptsOnly(result.cause)
                  ? "interrupted"
                  : "failed",
            );
          }
          if (Exit.isSuccess(result)) return result.value;
          const files = yield* Ref.get(changed);
          return yield* Effect.fail(
            Option.match(Cause.findErrorOption(result.cause), {
              onSome: (error) => errorOf(error, files),
              onNone: () =>
                Cause.hasInterruptsOnly(result.cause)
                  ? {
                      ...failure("cancelled", "Operation cancelled.", "Run the operation again."),
                      changed: files,
                    }
                  : { ...internal(), changed: files },
            }),
          );
        }),
      ).pipe(
        Effect.catchDefect(() =>
          Effect.flatMap(Ref.get(changed), (files) =>
            Effect.fail({ ...internal(), changed: files }),
          ),
        ),
      );
    }),
  ).pipe(Effect.catchDefect(() => Effect.fail(internal())));
