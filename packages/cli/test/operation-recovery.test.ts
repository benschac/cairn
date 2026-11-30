import { randomUUID } from "node:crypto";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Deferred, Duration, Effect, Fiber, FileSystem, Layer, Path, Schema, Struct } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { TestClock } from "effect/testing";
import { makeJournal } from "../src/operations/journal.ts";
import { migrations, sqliteClient } from "../src/trace-store.ts";

it.effect("reclaims drafts and warning reservations of a dead owner whose PID was reused", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(root, ".cairn");
    yield* fs.makeDirectory(directory);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const old = yield* makeJournal("old", "ids", "1", root);
      const live = yield* makeJournal("live", "ids", "2", root);
      const staleReporter = yield* makeJournal("stale", "status", "3", root);
      const status = yield* makeJournal("now", "status", "4", root);
      const file = ".cairn/spec.md";
      const stage = (log: typeof old) =>
        Effect.gen(function* () {
          const stageId = randomUUID();
          yield* log.reserve(file, stageId);
          const dir = path.join(directory, `.write-${stageId}`);
          yield* fs.makeDirectory(dir);
          yield* fs.writeFileString(path.join(dir, "spec.md"), "draft");
          return dir;
        });
      const abandoned = yield* stage(old);
      const active = yield* stage(live);
      const withUnrelatedFile = yield* stage(old);
      const unrelated = path.join(withUnrelatedFile, "keep.txt");
      yield* fs.writeFileString(unrelated, "keep");
      yield* sql`UPDATE operations SET owner_origin='another process' WHERE id IN ('old','stale')`;
      // A status process died after reserving the orphan warning but before returning it.
      yield* sql`UPDATE operations SET reporter='stale' WHERE id='old'`;
      // The dead owners stopped renewing their leases; another origin decides only once they lapse.
      yield* TestClock.adjust(Duration.seconds(31));
      const warnings = yield* status.warnings;
      expect(warnings).toEqual([
        "ids was interrupted. Changed files: none.",
        "status was interrupted. Changed files: none.",
      ]);
      const hasAbandoned = yield* fs.exists(abandoned);
      expect(hasAbandoned).toBe(false);
      const activeDraft = yield* fs.readFileString(path.join(active, "spec.md"));
      expect(activeDraft).toBe("draft");
      const unrelatedContents = yield* fs.readFileString(unrelated);
      expect(unrelatedContents).toBe("keep");
      const hasOldDraft = yield* fs.exists(path.join(withUnrelatedFile, "spec.md"));
      expect(hasOldDraft).toBe(false);
      yield* status.finish("ok", []);
      const laterWarnings = yield* staleReporter.warnings;
      expect(laterWarnings).toEqual([]);
    }).pipe(
      Effect.provide(
        migrations.pipe(Layer.provideMerge(sqliteClient(path.join(directory, "cairn.db")))),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

/**
 * Stages a draft for an operation whose owner runs where this process cannot see its PID, as a
 * host's operation looks to a status call in a container, lets `elapsed` pass without a renewal
 * and reports what status warns of and whether the draft is still there.
 */
const unseenOwner = (elapsed: Duration.Duration) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(root, ".cairn");
    yield* fs.makeDirectory(directory);
    return yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const host = yield* makeJournal("host", "ids", "1", root);
      const status = yield* makeJournal("status", "status", "2", root);
      const stageId = randomUUID();
      yield* host.reserve(".cairn/spec.md", stageId);
      const draft = path.join(directory, `.write-${stageId}`);
      yield* fs.makeDirectory(draft);
      yield* fs.writeFileString(path.join(draft, "spec.md"), "draft");
      // No process here has this PID.
      yield* sql`UPDATE operations SET owner_pid=2147483647 WHERE id='host'`;
      yield* TestClock.adjust(elapsed);
      const warnings = yield* status.warnings;
      const draftKept = yield* fs.exists(path.join(draft, "spec.md"));
      return { warnings, draftKept };
    }).pipe(
      Effect.provide(
        migrations.pipe(Layer.provideMerge(sqliteClient(path.join(directory, "cairn.db")))),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer));

it.effect("keeps the draft of an owner it cannot see while the owner's lease is fresh", () =>
  Effect.gen(function* () {
    const seen = yield* unseenOwner(Duration.seconds(29));
    expect(seen).toEqual({ warnings: [], draftKept: true });
  }),
);

it.effect("recovers an owner it cannot see once its lease has gone 31 seconds unrenewed", () =>
  Effect.gen(function* () {
    const seen = yield* unseenOwner(Duration.seconds(31));
    expect(seen).toEqual({
      warnings: ["ids was interrupted. Changed files: none."],
      draftKept: false,
    });
  }),
);

it.effect(
  "judges every lease at the instant status took the write lock, however long its scan runs",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const directory = path.join(root, ".cairn");
      yield* fs.makeDirectory(directory);
      const seen = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const dead = yield* makeJournal("dead", "ids", "1", root);
        const host = yield* makeJournal("host", "ids", "2", root);
        const stage = (log: typeof dead) =>
          Effect.gen(function* () {
            const stageId = randomUUID();
            yield* log.reserve(".cairn/spec.md", stageId);
            const draft = path.join(directory, `.write-${stageId}`, "spec.md");
            yield* fs.makeDirectory(path.dirname(draft));
            yield* fs.writeFileString(draft, "draft");
            return draft;
          });
        yield* stage(dead);
        const hostDraft = yield* stage(host);
        // Neither owner's PID is visible here. The dead one never renewed its lease; the host
        // renewed its own at 0, which is 15 seconds old when status starts.
        yield* sql`UPDATE operations SET owner_pid=2147483647 WHERE id IN ('dead','host')`;
        yield* sql`UPDATE operations SET renewed_at=NULL WHERE id='dead'`;
        yield* TestClock.adjust(Duration.seconds(15));
        // Cleaning the dead owner's draft takes 20 seconds, while status holds the write lock that
        // the host's renewal waits for.
        const slow = Struct.assign(fs, {
          remove: (...args: Parameters<typeof fs.remove>) =>
            TestClock.adjust(Duration.seconds(20)).pipe(Effect.andThen(fs.remove(...args))),
        });
        const status = yield* makeJournal("status", "status", "3", root).pipe(
          Effect.provideService(FileSystem.FileSystem, slow),
        );
        const warnings = yield* status.warnings;
        const hostDraftKept = yield* fs.exists(hostDraft);
        return { warnings, hostDraftKept };
      }).pipe(
        Effect.provide(
          migrations.pipe(Layer.provideMerge(sqliteClient(path.join(directory, "cairn.db")))),
        ),
      );
      expect(seen).toEqual({
        warnings: ["ids was interrupted. Changed files: none."],
        hostDraftKept: true,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a renewal that waited for the write lock is stamped when it is written", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(root, ".cairn");
    yield* fs.makeDirectory(directory);
    const renewed = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const operation = yield* makeJournal("op", "ids", "1", root);
      // Another transaction holds the write lock when the first renewal is due, 10 seconds in, and
      // for 30 seconds after.
      const holding = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const holder = yield* sql
        .withTransaction(
          Deferred.succeed(holding, undefined).pipe(Effect.andThen(Deferred.await(release))),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(holding);
      const heartbeat = yield* Effect.forkChild(operation.heartbeat);
      // The renewal falls due and waits for the lock, which is released 30 seconds later.
      yield* TestClock.adjust(Duration.seconds(10));
      yield* TestClock.adjust(Duration.seconds(30));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holder);
      // The release handed the lock to the waiting renewal, so it writes before this read.
      const renewedAt = SqlSchema.findOne({
        Request: Schema.Void,
        Result: Schema.Struct({ renewedAt: Schema.Int }),
        execute: () => sql`SELECT renewed_at FROM operations WHERE id='op'`,
      })(undefined);
      const stamped = yield* renewedAt;
      yield* Fiber.interrupt(heartbeat);
      return stamped;
    }).pipe(
      Effect.provide(
        migrations.pipe(Layer.provideMerge(sqliteClient(path.join(directory, "cairn.db")))),
      ),
    );
    expect(renewed).toEqual({ renewedAt: 40_000 });
  }).pipe(Effect.provide(NodeServices.layer)),
);
