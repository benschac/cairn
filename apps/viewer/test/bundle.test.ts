import { expect as assert, it } from "@effect/vitest";
import { Array, Effect, pipe, String } from "effect";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { vi } from "vitest";

import { demoTrace } from "../src/demo.ts";

/**
 * Lines of the demo's PRD and spec that read the same in a JavaScript string: no quote, backslash
 * or template character to escape. Long enough that no other module has one.
 */
const demoLines = pipe(
  Array.dedupe(
    Array.flatMap([demoTrace.prd.markdown, demoTrace.spec.markdown], (markdown) =>
      String.split(markdown, "\n"),
    ),
  ),
  Array.map(String.trim),
  Array.filter(
    (line) =>
      String.length(line) >= 40 &&
      !Array.some(['"', "'", "`", "\\"], (character) => String.includes(character)(line)),
  ),
);

/** Every file under `directory`, as one text. */
const textOf = (directory: string) =>
  Array.join(
    Array.map(
      Array.filter(readdirSync(directory, { recursive: true, withFileTypes: true }), (entry) =>
        entry.isFile(),
      ),
      (entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"),
    ),
    "\n",
  );

/**
 * Everything a build of `mode` writes, as one text: its chunks and the files it copies from
 * `public/`, which a bundle's chunks do not show.
 */
const bundleOf = (mode: string) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "prddd-bundle-"))),
    (outDir) =>
      Effect.tryPromise(() =>
        build({
          build: { emptyOutDir: true, outDir },
          configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
          logLevel: "silent",
          mode,
        }),
      ).pipe(Effect.map(() => textOf(outDir))),
    (outDir) => Effect.sync(() => rmSync(outDir, { force: true, recursive: true })),
  );

// A build takes a few seconds, and the three of them run one after another.
const BUILD_TIMEOUT = 120_000;

it.effect(
  "the demo build holds the demo trace, and the local and hosted builds hold no line of it",
  () =>
    Effect.gen(function* () {
      assert(Array.length(demoLines)).toBeGreaterThan(50);
      const bundles = yield* Effect.forEach(["demo", "serve", "hosted"], bundleOf);
      const [demo = "", local = "", hosted = ""] = bundles;
      const found = (bundle: string) =>
        Array.filter(demoLines, (line) => String.includes(line)(bundle));
      assert(Array.length(found(demo))).toBe(Array.length(demoLines));
      assert(found(local)).toEqual([]);
      assert(found(hosted)).toEqual([]);
    }),
  BUILD_TIMEOUT,
);

it.effect(
  "a source in the environment does not override the mode that names one",
  () =>
    Effect.gen(function* () {
      vi.stubEnv("PRDDD_SOURCE", "demo");
      const hosted = yield* bundleOf("hosted");
      assert(Array.filter(demoLines, (line) => String.includes(line)(hosted))).toEqual([]);
    }),
  BUILD_TIMEOUT,
);

it.effect("a build with a mode that names no source fails", () =>
  Effect.gen(function* () {
    // A source in the environment is what names one for the default mode, so this one has none.
    vi.stubEnv("PRDDD_SOURCE", "");
    const failure = yield* Effect.flip(bundleOf("production"));
    assert(String.includes("needs a data source")(globalThis.String(failure.cause))).toBe(true);
  }),
);
