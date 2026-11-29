import { constants } from "node:fs";
import { open } from "node:fs/promises";

import type { ManifestTask } from "@prddd/contract";
import type { Hotspot } from "@prddd/core/conflicts";
import { sectionsOf } from "@prddd/core/sections";
import { separableOf } from "@prddd/core/separable";
import {
  Array,
  ByteSize,
  Effect,
  FileSystem,
  HashMap,
  Option,
  Path,
  Predicate,
  String,
} from "effect";

import { shapeOf } from "./declarations.ts";
import { MainCheckout } from "./main-checkout.ts";

const SOURCE = /\.[cm]?[jt]sx?$/u;
const LARGEST = ByteSize.mebibytes(1);

/** Check each existing component, including links above a file that does not exist yet. */
const sourceOf = Effect.fn("hotspotSourceOf")(function* (root: string, file: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const realRoot = yield* fs.realPath(root);
  const parts = String.split(path.sep === "/" ? "/" : /[\\/]/u)(file);
  const normalized = path.normalize(file);
  if (
    path.isAbsolute(file) ||
    normalized === ".." ||
    String.startsWith(`..${path.sep}`)(normalized)
  ) {
    return yield* Effect.fail("cannot be read safely: path leaves the checkout");
  }
  let real = realRoot;
  // loop: resolve ancestors in order and stop at the first missing or unsafe component.
  for (const part of parts) {
    const next = path.join(real, part);
    if (part === ".." && real === realRoot)
      return yield* Effect.fail("cannot be read safely: path leaves the checkout");
    const found = yield* fs.lstat(next).pipe(
      Effect.asSome,
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
    );
    if (Option.isNone(found))
      return yield* Effect.fail("not written yet: each task would create it");
    real = found.value.type === "SymbolicLink" ? yield* fs.realPath(next) : next;
    const relative = path.relative(realRoot, real);
    if (
      relative === ".." ||
      String.startsWith(`..${path.sep}`)(relative) ||
      path.isAbsolute(relative)
    ) {
      return yield* Effect.fail("cannot be read safely: path leads outside the checkout");
    }
  }
  const info = yield* fs.stat(real);
  if (info.type !== "File") return yield* Effect.fail("cannot be read safely: not a regular file");
  if (!SOURCE.test(file)) return yield* Effect.fail("not JavaScript or TypeScript");
  if (ByteSize.isGreaterThan(info.size, LARGEST)) return yield* Effect.fail("larger than 1 MiB");
  // O_NONBLOCK avoids waiting on a FIFO swapped in after stat. Read only through this handle.
  // Darwin exposes O_NOFOLLOW_ANY in sys/fcntl.h but Node omits it from fs.constants.
  const noSymlinks = process.platform === "darwin" ? 0x20000000 : constants.O_NOFOLLOW;
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | noSymlinks;
  return yield* Effect.acquireUseRelease(
    Effect.tryPromise(() => open(real, flags)),
    (handle) =>
      Effect.gen(function* () {
        const opened = yield* Effect.tryPromise(() => handle.stat({ bigint: true }));
        const resolved = yield* fs.realPath(
          process.platform === "linux" ? `/proc/self/fd/${handle.fd}` : real,
        );
        if (
          resolved !== real ||
          !opened.isFile() ||
          BigInt.asUintN(64, opened.dev) !== info.dev ||
          !Option.contains(info.ino, BigInt.asUintN(64, opened.ino))
        ) {
          return yield* Effect.fail("cannot be read safely: file changed during read");
        }
        if (opened.size > BigInt(ByteSize.toNumberUnsafe(LARGEST)))
          return yield* Effect.fail("larger than 1 MiB");
        const buffer = Buffer.alloc(Number(opened.size) + 1);
        let used = 0;
        // loop: reads may be short; the extra byte detects growth without reading an unbounded file.
        while (used < buffer.length) {
          const { bytesRead } = yield* Effect.tryPromise(() =>
            handle.read(buffer, used, buffer.length - used),
          );
          if (bytesRead === 0) break;
          used += bytesRead;
        }
        if (used !== Number(opened.size))
          return yield* Effect.fail("cannot be read safely: file changed during read");
        return buffer.toString("utf8", 0, used);
      }),
    (handle) => Effect.promise(() => handle.close()),
  );
});

/** The plan prints one line for every hotspot, even when the source cannot be analyzed. */
export const hotspotLinesOf = Effect.fn("hotspotLinesOf")(function* (
  hotspots: ReadonlyArray<Hotspot>,
  tasks: ReadonlyArray<Pick<ManifestTask, "id" | "specSections">>,
  spec: string,
) {
  if (Array.isReadonlyArrayEmpty(hotspots)) return [];
  const root = yield* (yield* MainCheckout).root;
  const bodies: HashMap.HashMap<string, string> = HashMap.fromIterable(
    Array.getSomes(
      Array.map(sectionsOf(spec), ({ id, body }) =>
        Option.map(Option.fromUndefinedOr(id), (key) => [key, body] as const),
      ),
    ),
  );
  const byId = HashMap.fromIterable(
    Array.map(
      tasks,
      (task) =>
        [
          task.id,
          {
            id: task.id,
            bodies: Array.getSomes(Array.map(task.specSections, (id) => HashMap.get(bodies, id))),
          },
        ] as const,
    ),
  );
  return yield* Effect.forEach(hotspots, (hotspot) =>
    sourceOf(root, hotspot.path).pipe(
      Effect.flatMap((source) =>
        Effect.try({
          try: () =>
            Option.match(Option.fromUndefinedOr(shapeOf(hotspot.path, source)), {
              onNone: () => "does not parse",
              onSome: (declarations) =>
                separableOf(
                  declarations,
                  Array.getSomes(Array.map(hotspot.tasks, (id) => HashMap.get(byId, id))),
                ),
            }),
          catch: () => "could not analyze declarations",
        }),
      ),
      Effect.catch((error) =>
        Effect.succeed(Predicate.isString(error) ? error : "cannot be read safely"),
      ),
      Effect.map((reason) => `  ${hotspot.path}  ${Array.join(hotspot.tasks, " ")}  ${reason}`),
    ),
  );
});
