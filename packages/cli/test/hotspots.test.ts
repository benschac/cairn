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
      yield* fs.makeDirectory(path.join(root, "internal"));
      const files = [
        "internal/../readme.md",
        "missing/../../new.ts",
        "external/new.ts",
        "dangling.ts",
        "new/future.ts",
        "readme.md",
        "too-big.ts",
      ];
      const lines = yield* hotspotLinesOf(
        Array.map(files, (file) => ({ path: file, tasks: [] })),
        [],
        "",
      ).pipe(Effect.provide(MainCheckout.fixed(root)));
      expect(lines).toEqual([
        "  internal/../readme.md    not JavaScript or TypeScript",
        "  missing/../../new.ts    cannot be read safely: path leaves the checkout",
        "  external/new.ts    cannot be read safely: path leads outside the checkout",
        "  dangling.ts    cannot be read safely",
        "  new/future.ts    not written yet: each task would create it",
        "  readme.md    not JavaScript or TypeScript",
        "  too-big.ts    larger than 1 MiB",
      ]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("declines a file replaced between the path check and opening its handle", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const target = path.join(root, "source.ts");
      const replacement = path.join(root, "replacement.ts");
      yield* fs.writeFileString(target, "export const first = 1");
      yield* fs.writeFileString(replacement, "export const second = 2");
      const replaced = FileSystem.make({
        ...fs,
        stat: (file) => fs.stat(file).pipe(Effect.tap(() => fs.rename(replacement, target))),
      });
      const lines = yield* hotspotLinesOf([{ path: "source.ts", tasks: [] }], [], "").pipe(
        Effect.provideService(FileSystem.FileSystem, replaced),
        Effect.provide(MainCheckout.fixed(root)),
      );
      expect(lines).toEqual(["  source.ts    cannot be read safely: file changed during read"]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
