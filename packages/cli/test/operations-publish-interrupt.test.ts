import { operations } from "@prddd/contract";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, FileSystem, Path, Scope, String } from "effect";
import { SqlClient } from "effect/sql";

import { MainCheckout } from "../src/main-checkout.ts";
import { runOperation } from "../src/operations/run.ts";
import { sqliteClient } from "../src/trace-store.ts";
import { writeFileAtomic } from "../src/write-log.ts";

it.live("a cancellation that arrives while a file is being renamed still reports that file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(root, ".cairn");
    yield* fs.makeDirectory(directory);
    const renamed = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    // The rename has replaced the file, and its publication is not over yet.
    const slowRename: FileSystem.FileSystem["rename"] = (from, to) =>
      fs
        .rename(from, to)
        .pipe(
          Effect.andThen(
            String.endsWith("prd.md")(to)
              ? Deferred.succeed(renamed, undefined).pipe(Effect.andThen(Deferred.await(gate)))
              : Effect.void,
          ),
        );
    const request = yield* Scope.make();
    const signal = yield* Effect.abortSignal.pipe(Effect.provideService(Scope.Scope, request));
    const worker = yield* runOperation(
      {
        ...operations.ids,
        run: () =>
          writeFileAtomic(".cairn/prd.md", "saved").pipe(
            Effect.orDie,
            Effect.andThen(Effect.never),
          ),
      },
      { check: false },
      undefined,
      signal,
    ).pipe(
      Effect.flip,
      Effect.provide(MainCheckout.fixed(root)),
      Effect.provideService(FileSystem.FileSystem, { ...fs, rename: slowRename }),
      Effect.forkChild,
    );
    yield* Deferred.await(renamed);
    yield* Scope.close(request, Exit.void);
    // Give the cancellation time to reach the rename before it completes.
    yield* Effect.sleep("100 millis");
    yield* Deferred.succeed(gate, undefined);
    const error = yield* Fiber.join(worker);
    expect(error).toMatchObject({ code: "cancelled", changed: [".cairn/prd.md"] });
    const bytes = yield* fs.readFileString(path.join(directory, "prd.md"));
    expect(bytes).toBe("saved");
    const rows = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql`SELECT outcome,changed FROM operations WHERE name='ids'`;
    }).pipe(Effect.provide(sqliteClient(path.join(directory, "cairn.db"))));
    expect(rows).toEqual([{ outcome: "interrupted", changed: '[".cairn/prd.md"]' }]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
