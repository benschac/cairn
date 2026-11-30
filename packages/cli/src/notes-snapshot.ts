import { constants } from "node:fs";
import { copyFile, open, stat, truncate } from "node:fs/promises";
import { NodeFileSystem } from "@effect/platform-node";
import type { Note } from "@prddd/contract";
import { Array, Effect, Equal, FileSystem, Option, Path, Predicate, Ref, Schema } from "effect";
import { TraceStore } from "./trace-store.ts";

class NotesSnapshotError extends Schema.TaggedError<
  NotesSnapshotError,
  { readonly brand: unique symbol }
>()("NotesSnapshotError", { message: Schema.String }) {}

interface SnapshotFile {
  readonly suffix: string;
  readonly size: bigint;
  readonly identity: string;
  readonly modified: string;
  readonly walHeader: string | null;
}

// A WAL reset changes the salt in its 32-byte header. Appending frames leaves it intact.
const walHeader = async (file: string) => {
  const handle = await open(file, "r");
  try {
    const bytes = Buffer.alloc(32);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return bytes.subarray(0, bytesRead).toString("hex");
  } finally {
    await handle.close();
  }
};

const inspect = (database: string, suffix: string) =>
  Effect.tryPromise({
    try: async (): Promise<Option.Option<SnapshotFile>> => {
      try {
        const name = database + suffix;
        const info = await stat(name, { bigint: true });
        return Option.some({
          suffix,
          size: info.size,
          modified: `${info.mtimeNs}:${info.ctimeNs}`,
          identity: `${info.dev}:${info.ino}`,
          walHeader: suffix === "-wal" ? await walHeader(name) : null,
        });
      } catch (error) {
        if (Predicate.hasProperty(error, "code") && error.code === "ENOENT") return Option.none();
        throw error;
      }
    },
    catch: () => new NotesSnapshotError({ message: "Could not inspect the notes database." }),
  });

const snapshotFiles = (database: string) =>
  Effect.forEach(["", "-wal", "-journal"], (suffix) => inspect(database, suffix)).pipe(
    Effect.map(Array.getSomes),
  );

// The private SQLite reader recovers only complete, checksum-valid committed transactions in
// this prefix. A later commit in the same generation is picked up on the next refresh.
const sameGeneration = (before: ReadonlyArray<SnapshotFile>, after: ReadonlyArray<SnapshotFile>) =>
  Array.length(before) === Array.length(after) &&
  Array.every(before, (file, index) => {
    const current = after[index];
    if (current === undefined || current.suffix !== file.suffix) return false;
    return file.suffix === "-wal"
      ? current.identity === file.identity &&
          current.walHeader === file.walHeader &&
          current.size >= file.size
      : Equal.equals(current, file);
  });

export const watchNotes = Effect.fn("watch.notes")(function* (database: string) {
  const path = yield* Path.Path;
  const cached = yield* Ref.make(
    Option.none<{
      files: ReadonlyArray<SnapshotFile>;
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
        yield* Effect.forEach(files, ({ suffix, size }) =>
          Effect.tryPromise({
            try: async () => {
              await copyFile(database + suffix, local + suffix, constants.COPYFILE_FICLONE);
              if (suffix === "-wal") await truncate(local + suffix, globalThis.Number(size));
            },
            catch: () =>
              new NotesSnapshotError({
                message: "Could not snapshot the notes database. Retrying.",
              }),
          }),
        );
        const after = yield* snapshotFiles(database);
        if (!sameGeneration(files, after))
          return yield* new NotesSnapshotError({
            message: "The notes database changed during the snapshot. Retrying.",
          });
        return yield* TraceStore.use((store) => store.notes).pipe(
          Effect.provide(TraceStore.layerAt(local)),
        );
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    );
    yield* Ref.set(cached, Option.some({ files, notes }));
    return notes;
  });
});
