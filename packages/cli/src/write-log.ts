import { randomUUID } from "node:crypto";
import type { PlatformError } from "effect/PlatformError";
import { Context, Effect, FileSystem, Option, Path, Ref } from "effect";
import { checkedEntry } from "./operations/paths.ts";
import { replaceFile } from "./atomic-write.ts";

/** Per-operation successful replacements, with repo-relative paths suitable for the operation log. */
export class WriteLog extends Context.Service<
  WriteLog,
  {
    readonly root: string;
    readonly changed: Ref.Ref<ReadonlyArray<string>>;
    /** Publish a fully prepared workspace directory, including the operation record for crash recovery. */
    readonly bootstrap: (
      draft: string,
      files: ReadonlyArray<string>,
      rename: Effect.Effect<void, PlatformError>,
    ) => Effect.Effect<void, PlatformError>;
    readonly reserve: (file: string, stageId: string) => Effect.Effect<void>;
    readonly staged: (file: string, device: string, inode: string) => Effect.Effect<void>;
    readonly publish: (
      file: string,
      device: string,
      inode: string,
      rename: Effect.Effect<void, PlatformError>,
    ) => Effect.Effect<void, PlatformError>;
  }
>()("@prddd/cli/WriteLog") {}

export const writeFileAtomic = Effect.fn("operation.writeFileAtomic")(function* (
  target: string,
  contents: string | Uint8Array,
) {
  const path = yield* Path.Path;
  const log = yield* WriteLog;
  const relative = path.isAbsolute(target) ? path.relative(log.root, target) : target;
  yield* checkedEntry(log.root, relative, "File");
  const file = path.join(log.root, relative);
  const fs = yield* FileSystem.FileSystem;
  const stageId = randomUUID();
  yield* log.reserve(relative, stageId);
  return yield* replaceFile(
    file,
    contents,
    (stagedFile, rename) =>
      Effect.gen(function* () {
        const stat = yield* fs.stat(stagedFile);
        const inode = Option.getOrThrow(stat.ino);
        yield* log.staged(relative, stat.dev.toString(), inode.toString());
        yield* Effect.uninterruptible(
          log.publish(relative, stat.dev.toString(), inode.toString(), rename),
        );
      }),
    stageId,
  );
});
