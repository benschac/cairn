import { randomUUID } from "node:crypto";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Duration, Effect, FileSystem, Layer, Path } from "effect";
import { SqlClient } from "effect/sql";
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
