import { NoteRecord } from "@prddd/contract";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Array, Effect, FileSystem, Option, Path, Result, Stream, String, Struct } from "effect";
import { Git } from "../src/git.ts";
import { TraceStore } from "../src/trace-store.ts";
import { traceStream } from "../src/trace-stream.ts";
import { watchNotes } from "../src/notes-snapshot.ts";

it.live(
  "recovers from invalid input and rebuilds after a directory entry is replaced",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const dir = path.join(root, ".cairn");
      yield* fs.makeDirectory(dir);
      const file = (name: string) => path.join(dir, name);
      yield* fs.writeFileString(file("prd.md"), "# PRD {#prd.product}");
      yield* fs.writeFileString(file("spec.md"), "# Spec {#spec.spec}");
      const manifest =
        '{"version":1,"feature":"product","baseBranch":"main","tasks":[{"branch":"plan/01-one","commits":[],"dependsOn":[],"files":[],"humanGate":{"required":false,"reasons":[]},"id":"t1","model":"sonnet","parent":null,"prdSections":["prd.product"],"reasoning":"high","sessions":[],"specSections":["spec.spec"],"status":"pending","title":"One","worktree":null}]}';
      yield* fs.writeFileString(file("manifest.json"), "{");
      const running = '{"ts":"2026-11-29T12:00:00.000Z","taskId":"t1","status":"running"}\n';
      let seen = 0;
      let watchers = 0;
      const observed = Struct.assign(fs, {
        watch: (target: string) =>
          Stream.suspend(() => {
            watchers += 1;
            // Once the event log is replaced, continuous change notifications must not starve the poll.
            const activity = Stream.tick("10 millis").pipe(
              Stream.filter(() => seen >= 3 && target === dir),
              Stream.map((): FileSystem.WatchEvent => ({ _tag: "Update", path: "events.jsonl" })),
            );
            return fs.watch(target).pipe(
              Stream.merge(activity),
              Stream.ensuring(
                Effect.sync(() => {
                  watchers -= 1;
                }),
              ),
            );
          }),
      });
      const results = yield* traceStream(root).pipe(
        Stream.tap(() =>
          Effect.gen(function* () {
            seen += 1;
            if (seen === 1) yield* fs.writeFileString(file("manifest.json"), manifest);
            if (seen === 2)
              yield* fs.writeFileString(file("events.jsonl"), String.repeat(3000)(running), {
                flag: "a",
              });
            if (seen === 3) {
              yield* fs.writeFileString(file("replacement"), "");
              yield* fs.rename(file("replacement"), file("events.jsonl"));
            }
          }),
        ),
        Stream.take(4),
        Stream.runCollect,
        Effect.provideService(FileSystem.FileSystem, observed),
        Effect.provide(Git.memory()),
      );
      expect(watchers).toBe(0);
      expect(
        Array.map(results, (result) =>
          Result.match(result, {
            onFailure: (error) => error.message,
            onSuccess: (trace) => Option.getOrThrow(Array.head(trace.tasks)).status,
          }),
        ),
      ).toEqual([expect.stringContaining("manifest.json"), "pending", "running", "pending"]);
      const files = yield* fs.readDirectory(dir);
      expect(files).not.toContain("cairn.db");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000,
);

it.live(
  "reads committed WAL notes and leaves a checkpointed repository free of SQLite sidecars",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const database = path.join(root, "cairn.db");
      const snapshot = yield* watchNotes(database);
      // Every filesystem method in this layer is unimplemented. The adapter must read
      // SQLite without asking the command's repository filesystem to stage scratch files.
      const read = snapshot.pipe(
        Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
      );
      const note = NoteRecord.make({
        anchor: "/task/t2",
        author: "agent:test",
        body: "first",
        kind: "note",
        label: null,
        resolvedAt: null,
        session: null,
        status: "open",
        task: null,
      });
      yield* Effect.gen(function* () {
        const store = yield* TraceStore;
        yield* store.addNote(note);
        const first = yield* read;
        expect(Array.map(first, (n) => n.body)).toEqual(["first"]);
        yield* store.addNote(Struct.assign(note, { body: "second" }));
        const updated = yield* read;
        expect(
          Array.sort(
            Array.map(updated, (n) => n.body),
            String.Order,
          ),
        ).toEqual(["first", "second"]);
      }).pipe(Effect.provide(TraceStore.layerAt(database)));
      const before = yield* fs.readDirectory(root);
      expect(before).toEqual(["cairn.db"]);
      const current = yield* read;
      expect(current).toHaveLength(2);
      const after = yield* fs.readDirectory(root);
      expect(after).toEqual(before);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30000,
);
