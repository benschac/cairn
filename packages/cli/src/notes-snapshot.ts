import { constants } from "node:fs";
import { copyFile, stat } from "node:fs/promises";
import { NodeFileSystem } from "@effect/platform-node";
import type { Note } from "@prddd/contract";
import { Array, Effect, Equal, FileSystem, Option, Path, Predicate, Ref, Schema } from "effect";
import { readNotes, sqliteClient } from "./trace-store.ts";

class NotesSnapshotError extends Schema.TaggedError<
  NotesSnapshotError,
  { readonly brand: unique symbol }
>()("NotesSnapshotError", { message: Schema.String }) {}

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
      catch: () => new NotesSnapshotError({ message: "Could not inspect the notes database." }),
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
              new NotesSnapshotError({
                message: "Could not snapshot the notes database. Retrying.",
              }),
          }),
        );
        const after = yield* snapshotFiles(database);
        if (!Equal.equals(files, after))
          return yield* new NotesSnapshotError({
            message: "The notes database changed during the snapshot. Retrying.",
          });
        return yield* readNotes.pipe(Effect.provide(sqliteClient(local)));
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    );
    yield* Ref.set(cached, Option.some({ files, notes }));
    return notes;
  });
});
