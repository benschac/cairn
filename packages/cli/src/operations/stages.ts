import { rmdir } from "node:fs/promises";
import { Effect, FileSystem, Option, Path, Predicate, Schema } from "effect";
import { checkedEntry } from "./paths.ts";

const isStageId = Schema.is(Schema.String.check(Schema.isUUID(4)));

/** Remove only the reserved draft and its empty directory. Never sweep a sibling writer's stage. */
export const cleanStage = Effect.fnUntraced(function* (
  root: string,
  stage: { readonly path: string; readonly stageId: string },
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  if (!isStageId(stage.stageId) || Option.isNone(path.resolveWithin(root, stage.path))) return;
  const relative = path.join(path.dirname(stage.path), `.write-${stage.stageId}`);
  const safe = (entry: string, kind: "Directory" | "File") =>
    checkedEntry(root, entry, kind).pipe(Effect.catchDefect(() => Effect.succeed(false)));
  if (!(yield* safe(relative, "Directory"))) return;
  const draft = path.join(relative, path.basename(stage.path));
  if (yield* safe(draft, "File")) yield* fs.remove(path.join(root, draft), { force: true });
  // fs.remove({recursive:true}) could delete an unrelated file placed here since the crash.
  yield* Effect.tryPromise(() => rmdir(path.join(root, relative))).pipe(
    Effect.catch((error) =>
      Predicate.hasProperty(error.cause, "code") &&
      (error.cause.code === "ENOTEMPTY" ||
        error.cause.code === "ENOENT" ||
        error.cause.code === "EEXIST")
        ? Effect.void
        : Effect.die(error),
    ),
  );
});
