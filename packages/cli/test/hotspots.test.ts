import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Array, Effect, FileSystem, Path, String } from "effect";

import { hotspotLinesOf } from "../src/hotspots.ts";
import { MainCheckout } from "../src/main-checkout.ts";

it.effect("reports unreadable links separately from files that would be created", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const outside = yield* fs.makeTempDirectoryScoped();
      yield* fs.symlink(outside, path.join(root, "external"));
      yield* fs.symlink(path.join(root, "missing.ts"), path.join(root, "dangling.ts"));
      yield* fs.writeFileString(path.join(root, "readme.md"), "documentation");
      yield* fs.writeFileString(path.join(root, "too-big.ts"), String.repeat(1024 * 1024 + 1)(" "));
      const files = ["external/new.ts", "dangling.ts", "new/future.ts", "readme.md", "too-big.ts"];
      const lines = yield* hotspotLinesOf(
        Array.map(files, (file) => ({ path: file, tasks: [] })),
        [],
        "",
      ).pipe(Effect.provide(MainCheckout.fixed(root)));
      expect(lines).toEqual([
        "  external/new.ts    cannot be read safely: path leads outside the checkout",
        "  dangling.ts    cannot be read safely",
        "  new/future.ts    not written yet: each task would create it",
        "  readme.md    not JavaScript or TypeScript",
        "  too-big.ts    larger than 1 MiB",
      ]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
