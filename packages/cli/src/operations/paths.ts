import { Array, Effect, FileSystem, Option, Path, String } from "effect";

/** Walk from the already bound checkout, inspecting each entry without following symbolic links. */
export const checkedEntry = Effect.fn("operation.checkedEntry")(function* (
  root: string,
  relative: string,
  kind: "File" | "Directory",
  singleLink: boolean = false,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const parts = String.split(relative, path.sep === "\\" ? /[\\/]/u : "/");
  if (
    path.isAbsolute(relative) ||
    Option.isSome(Array.findFirst(parts, (p) => p === ".." || p === "." || p === ""))
  )
    return yield* Effect.die("Invalid repository path");
  let current = root;
  // loop: stop at the first absent component or invalid directory entry.
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const info = yield* fs.lstat(current).pipe(
      Effect.asSome,
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
    );
    if (Option.isNone(info)) return false;
    const leaf = index + 1 === parts.length;
    if (
      info.value.type !== (leaf ? kind : "Directory") ||
      (leaf && singleLink && Option.exists(info.value.nlink, (n) => n !== 1n))
    )
      return yield* Effect.die("Unsafe repository path");
  }
  return true;
});

export const checkDatabasePaths = Effect.fn("operation.checkDatabasePaths")(function* (
  root: string,
) {
  const path = yield* Path.Path;
  yield* Effect.forEach(
    ["cairn.db", "cairn.db-wal", "cairn.db-shm", "cairn.db-journal"],
    (file) => checkedEntry(root, path.join(".cairn", file), "File", true),
    { discard: true },
  );
});
