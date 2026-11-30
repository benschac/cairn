import { randomUUID } from "node:crypto";
import type { Operation, Operational, OperationError } from "@prddd/contract";
import {
  Array,
  Cause,
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  RcMap,
  Ref,
  Schema,
  SchemaAST,
  SchemaIssue,
  Scope,
} from "effect";

import { MainCheckout } from "../main-checkout.ts";
import { migrations, sqliteClient } from "../trace-store.ts";
import { WriteLog } from "../write-log.ts";
import { checkedEntry, checkDatabasePaths } from "./paths.ts";
import { makeJournal, startOperation } from "./journal.ts";

import type { SqlClient } from "effect/sql";

type Progress = (message: string, done?: number, total?: number) => Effect.Effect<void>;

export class OperationContext extends Context.Service<
  OperationContext,
  {
    readonly progress: Progress;
    readonly id: string;
    readonly database: Effect.Effect<SqlClient.SqlClient>;
    readonly interruptedWarnings: Effect.Effect<ReadonlyArray<string>>;
    /** Records what a stopped operation published but never committed, as `status` does. */
    readonly reconcile: (operation: string) => Effect.Effect<void>;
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
/** The failure of any operation but init in a checkout without `.cairn/`. */
export const notInitialized = () =>
  failure("not-initialized", "The repository has no .cairn directory.", "Call init first.");
export const errorOf = (error: Operational, changed: ReadonlyArray<string>): OperationError => ({
  ...error.operationError(),
  message: error.message,
  changed: Array.dedupe(Array.appendAll(error.operationError().changed ?? [], changed)),
});

// Concurrent operations in this process must share the driver's transaction semaphore.
const databases = Effect.runSync(
  RcMap.make({
    lookup: (filename: string) =>
      Layer.build(migrations.pipe(Layer.provideMerge(sqliteClient(filename)))),
  }).pipe(Effect.provideService(Scope.Scope, Scope.makeUnsafe())),
);

const safeIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: () => "Invalid input.",
  checkHook: () => "Invalid input.",
});
const invalidInput = (schema: Schema.Top, error: Schema.SchemaError) => {
  const segments = Array.head(safeIssues(error.issue).issues).pipe(
    Option.flatMap((issue) => Option.fromUndefinedOr(issue.path)),
    Option.getOrElse(() => []),
  );
  let ast = SchemaAST.toEncoded(schema.ast);
  const fields: string[] = [];
  // loop: each component must be declared by the preceding schema node.
  for (const segment of segments) {
    const key = Predicate.isPropertyKey(segment) ? segment : segment.key;
    const property = SchemaAST.isObjects(ast)
      ? Array.findFirst(ast.propertySignatures, (field) => field.name === key)
      : Option.none();
    if (Option.isNone(property))
      return failure("invalid-input", "Invalid input.", "Check the operation input.");
    fields.push(property.value.name.toString());
    ast = property.value.type;
  }
  return failure(
    "invalid-input",
    "Invalid input.",
    "Check the operation input.",
    Array.isReadonlyArrayEmpty(fields) ? null : Array.join(fields, "."),
  );
};

// The adapter keeps the request fiber alive to receive its structured error and
// aborts this signal to cancel the worker. Interrupting the request fiber itself
// still has Effect's usual interruption semantics.
const cancelledBy = (signal: AbortSignal) =>
  Effect.callback<never>((resume) => {
    const abort = () => resume(Effect.interrupt);
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });

export const runOperation = <I extends Schema.Top, O extends Schema.Top, R>(
  op: Operation<I, O> & {
    readonly run: (input: I["Type"]) => Effect.Effect<O["Type"], Operational, R>;
  },
  rawInput: unknown,
  progress: Progress = () => Effect.void,
  signal?: AbortSignal,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const input = yield* Schema.decodeUnknownEffect(op.input)(rawInput, {
        onExcessProperty: "error",
      }).pipe(Effect.mapError((error) => invalidInput(op.input, error)));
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
      if (!initialized && op.name !== "init") return yield* Effect.fail(notInitialized());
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
          const sql = yield* RcMap.get(databases, path.join(directory, "cairn.db")).pipe(
            Effect.provideService(Scope.Scope, scope),
          );
          return yield* makeJournal(id, op.name, started, root).pipe(
            Effect.provideContext(
              sql.pipe(Context.add(FileSystem.FileSystem, fs), Context.add(Path.Path, path)),
            ),
          );
        }).pipe(Effect.orDie),
      );
      // Set once the journal is in place: at once in a checkout that has `.cairn/`, and for init
      // once its bootstrap renames the new `.cairn/` into place.
      const visible = yield* Deferred.make<void>();
      const bootstrap: (typeof WriteLog)["Service"]["bootstrap"] = (draft, files, rename) =>
        Effect.gen(function* () {
          // Put the open operation record in the prepared directory before publishing it. A process
          // killed immediately after rename leaves both the files and their recovery record in place.
          yield* startOperation(id, op.name, started, files).pipe(
            Effect.provide(
              migrations.pipe(Layer.provideMerge(sqliteClient(path.join(draft, "cairn.db")))),
            ),
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.orDie,
          );
          yield* Effect.uninterruptible(rename.pipe(Effect.andThen(Ref.set(changed, files))));
          yield* open;
          yield* Deferred.succeed(visible, undefined);
        });
      const reserve = (file: string, stageId: string) =>
        Effect.flatMap(open, (journal) => journal.reserve(file, stageId));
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
          if (initialized) {
            yield* open;
            yield* Deferred.succeed(visible, undefined);
          }
          // The owner renews the operation's lease while it runs, so another PID namespace sharing
          // the checkout does not take it for abandoned. It starts once the journal is visible,
          // which for init is after its bootstrap, and stops before the journal records the end.
          const heartbeat = yield* Effect.forkChild(
            Deferred.await(visible).pipe(
              Effect.andThen(open),
              Effect.flatMap((journal) => journal.heartbeat),
            ),
          );
          const result = yield* Effect.exit(
            restore(
              (signal === undefined
                ? op.run(input)
                : signal.aborted
                  ? Effect.interrupt
                  : Effect.raceFirst(op.run(input), cancelledBy(signal))
              ).pipe(
                Effect.provideService(
                  WriteLog,
                  WriteLog.of({ root, changed, reserve, staged, publish, bootstrap }),
                ),
                Effect.provideService(
                  OperationContext,
                  OperationContext.of({
                    progress,
                    id,
                    database: Effect.map(open, (j) => j.sql),
                    interruptedWarnings:
                      op.name === "status"
                        ? Effect.flatMap(open, (j) => j.warnings)
                        : Effect.succeed([]),
                    reconcile: (operation) => Effect.flatMap(open, (j) => j.reconcile(operation)),
                  }),
                ),
              ),
            ),
          );
          yield* Fiber.interrupt(heartbeat);
          const files = yield* Ref.get(changed);
          if (initialized || (yield* exists)) {
            const journal = yield* open;
            yield* journal.finish(
              Exit.isSuccess(result)
                ? "ok"
                : Cause.hasInterruptsOnly(result.cause)
                  ? "interrupted"
                  : "failed",
              files,
              Exit.isFailure(result) &&
                Option.exists(Cause.findErrorOption(result.cause), (error) =>
                  Predicate.isTagged(error, "StatusWithInterruptedWarnings"),
                ),
            );
          }
          if (Exit.isSuccess(result)) return result.value;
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
