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
  const parts = String.split(path.sep)(file);
  if (path.isAbsolute(file) || Array.contains(parts, "..")) {
    return yield* Effect.fail("cannot be read safely: path leaves the checkout");
  }
  let real = realRoot;
  // loop: resolve ancestors in order and stop at the first missing or unsafe component.
  for (const part of parts) {
    const next = path.join(real, part);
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
  return yield* fs.readFileString(real);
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
      Effect.map((source) =>
        Option.match(Option.fromUndefinedOr(shapeOf(hotspot.path, source)), {
          onNone: () => "does not parse",
          onSome: (declarations) =>
            separableOf(
              declarations,
              Array.getSomes(Array.map(hotspot.tasks, (id) => HashMap.get(byId, id))),
            ),
        }),
      ),
      Effect.catch((error) =>
        Effect.succeed(Predicate.isString(error) ? error : "cannot be read safely"),
      ),
      Effect.map((reason) => `  ${hotspot.path}  ${Array.join(hotspot.tasks, " ")}  ${reason}`),
    ),
  );
});
