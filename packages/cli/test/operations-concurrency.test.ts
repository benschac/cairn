import { operations } from "@prddd/contract";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Array, Deferred, Effect, Exit, Fiber, FileSystem, Path, Schema, Scope } from "effect";
import { MainCheckout } from "../src/main-checkout.ts";
import { runOperation } from "../src/operations/run.ts";
import { writeFileAtomic } from "../src/write-log.ts";

const checkout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  yield* fs.makeDirectory(path.join(root, ".cairn"));
  return MainCheckout.fixed(root);
});

it.effect("concurrent writers in one checkout finish and publish every distinct file", () =>
  Effect.gen(function* () {
    const layer = yield* checkout;
    const writes = Array.map(["one", "two", "three"], (name) =>
      runOperation(
        {
          ...operations.ids,
          output: Schema.Void,
          run: () => writeFileAtomic(`.cairn/${name}.md`, name).pipe(Effect.orDie),
        },
        { check: false },
      ),
    );
    yield* Effect.all(writes, { concurrency: "unbounded" }).pipe(Effect.provide(layer));
    const root = yield* Effect.flatMap(MainCheckout, (repo) => repo.root).pipe(
      Effect.provide(layer),
    );
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files = yield* Effect.forEach(["one", "two", "three"], (name) =>
      fs.readFileString(path.join(root, ".cairn", name + ".md")),
    );
    expect(files).toEqual(["one", "two", "three"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "the adapter receives cancellation with all published paths after aborting its worker",
  () =>
    Effect.gen(function* () {
      const layer = yield* checkout;
      const request = yield* Scope.make();
      const signal = yield* Effect.abortSignal.pipe(Effect.provideService(Scope.Scope, request));
      const ready = yield* Deferred.make<void>();
      const worker = yield* runOperation(
        {
          ...operations.ids,
          run: () =>
            writeFileAtomic(".cairn/prd.md", "saved").pipe(
              Effect.orDie,
              Effect.andThen(Deferred.succeed(ready, undefined)),
              Effect.andThen(Effect.never),
            ),
        },
        { check: false },
        undefined,
        signal,
      ).pipe(Effect.flip, Effect.provide(layer), Effect.forkChild);
      yield* Deferred.await(ready);
      yield* Scope.close(request, Exit.void);
      const error = yield* Fiber.join(worker);
      expect(error).toMatchObject({ code: "cancelled", changed: [".cairn/prd.md"] });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("empty-input operations redact unknown field names", () =>
  Effect.gen(function* () {
    const layer = yield* checkout;
    const errors = yield* Effect.forEach([operations["serve-stop"], operations.lint], (op) =>
      runOperation(
        { ...op, output: Schema.Never, run: () => Effect.die("unexpected execution") },
        { privateField: "private value" },
      ).pipe(Effect.flip, Effect.provide(layer)),
    );
    Array.forEach(errors, (error) =>
      expect(error).toMatchObject({
        code: "invalid-input",
        field: null,
        message: "Invalid input.",
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
