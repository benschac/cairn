import { constants } from "node:fs";
import { copyFile, stat } from "node:fs/promises";
import { NodeFileSystem } from "@effect/platform-node";
import type { Note, Trace } from "@prddd/contract";
import { traceOf } from "@prddd/core/trace";
import {
  Array,
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Equal,
  Ref,
  Result,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { inputsHashOf, loadInputWithNotes } from "./load-trace.ts";
import { MainCheckout } from "./main-checkout.ts";
import { readNotes, sqliteClient } from "./trace-store.ts";

export class TraceLoadError extends Schema.TaggedError<TraceLoadError>()("TraceLoadError", {
  message: Schema.String,
}) {}

// A read-only SQLite connection can still create WAL and SHM files. Open a private copy
// of the database and its journals, after checking that the source stayed still during copying.
const snapshotFiles = (database: string) =>
  Effect.forEach(["", "-wal", "-journal"], (suffix) =>
    Effect.tryPromise({
      try: async () => {
        try {
          const info = await stat(database + suffix, { bigint: true });
          return Option.some({
            suffix,
            stamp: `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`,
          });
        } catch (error) {
          if (Predicate.hasProperty(error, "code") && error.code === "ENOENT")
            return Option.none<{ suffix: string; stamp: string }>();
          throw error;
        }
      },
      catch: () => new TraceLoadError({ message: "Could not inspect the notes database." }),
    }),
  ).pipe(Effect.map(Array.getSomes));

export const watchNotes = Effect.fn("watch.notes")(function* (database: string) {
  const path = yield* Path.Path;
  const cached = yield* Ref.make(
    Option.none<{
      files: ReadonlyArray<{ suffix: string; stamp: string }>;
      notes: ReadonlyArray<Note>;
    }>(),
  );
  return Effect.gen(function* () {
    const files = yield* snapshotFiles(database);
    if (!Array.some(files, (file) => file.suffix === "")) {
      yield* Ref.set(cached, Option.none());
      return [];
    }
    const previous = yield* Ref.get(cached);
    if (Option.isSome(previous) && Equal.equals(previous.value.files, files))
      return previous.value.notes;
    const notes = yield* Effect.scoped(
      Effect.gen(function* () {
        const scratch = yield* FileSystem.FileSystem;
        const dir = yield* scratch.makeTempDirectoryScoped({ prefix: "prddd-watch-" });
        const local = path.join(dir, "cairn.db");
        yield* Effect.forEach(files, ({ suffix }) =>
          Effect.tryPromise({
            try: () => copyFile(database + suffix, local + suffix, constants.COPYFILE_FICLONE),
            catch: () =>
              new TraceLoadError({ message: "Could not snapshot the notes database. Retrying." }),
          }),
        );
        const after = yield* snapshotFiles(database);
        if (!Equal.equals(files, after))
          return yield* new TraceLoadError({
            message: "The notes database changed during the snapshot. Retrying.",
          });
        return yield* readNotes.pipe(Effect.provide(sqliteClient(local)));
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    );
    yield* Ref.set(cached, Option.some({ files, notes }));
    return notes;
  });
});

export const traceStream = (root: string) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const last = yield* Ref.make(Option.none<string>());
      const database = path.join(root, ".cairn", "cairn.db");
      const notes = yield* watchNotes(database);
      const load = loadInputWithNotes(notes).pipe(Effect.provide(MainCheckout.fixed(root)));
      const refresh = Effect.gen(function* () {
        const input = yield* load;
        const hash = inputsHashOf(input);
        const previous = yield* Ref.get(last);
        if (Option.contains(previous, hash)) return [];
        const trace = traceOf(input);
        yield* Ref.set(last, Option.some(hash));
        return [Result.succeed(trace)];
      }).pipe(
        Effect.catch((error) =>
          Effect.as(Ref.set(last, Option.none()), [
            Result.fail(new TraceLoadError({ message: error.message })),
          ]),
        ),
      );
      const watch = (file: string) =>
        fs.watch(file).pipe(
          Stream.retry(Schedule.spaced("1 second")),
          Stream.repeat(Schedule.spaced("1 second")),
          Stream.map(() => undefined),
        );
      const triggers = Stream.mergeAll(
        Array.map([".cairn", ".git/refs", ".git/HEAD", ".git/packed-refs"], (file) =>
          watch(path.join(root, file)),
        ),
        { concurrency: "unbounded" },
      ).pipe(Stream.debounce("100 millis"), Stream.merge(Stream.tick("2 seconds")));
      return Stream.concat(Stream.make(undefined), triggers).pipe(
        Stream.mapEffect(() => refresh),
        Stream.flatMap((results: ReadonlyArray<Result.Result<Trace, TraceLoadError>>) =>
          Stream.fromIterable(results),
        ),
      );
    }),
  );
