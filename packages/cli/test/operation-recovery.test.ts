import { randomUUID } from "node:crypto";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";
import { SqlClient } from "effect/sql";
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
