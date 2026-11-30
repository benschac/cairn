import { copyFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";
import { NoteRecord, type Trace } from "@prddd/contract";
import { SqliteMigrator } from "@effect/sql-sqlite-node";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  Clock,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Number,
  Option,
  Path,
  Queue,
  Ref,
  Result,
  Schedule,
  Stream,
  String,
  Struct,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { SqlClient } from "effect/sql";
import { migration as init } from "../src/migrations/0001_init.ts";
import { migration as notes } from "../src/migrations/0002_notes.ts";
import { Git } from "../src/git.ts";
import { sqliteClient, TraceStore } from "../src/trace-store.ts";
import { type TraceLoadError, traceStream } from "../src/trace-stream.ts";
import { watchNotes } from "../src/notes-snapshot.ts";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, copyFile: vi.fn<typeof fs.copyFile>(fs.copyFile) };
});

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
        const fsPromises = yield* Effect.promise(() =>
          vi.importActual<typeof import("node:fs/promises")>("node:fs/promises"),
        );
        const writer = yield* Effect.acquireRelease(
          Effect.sync(() => new DatabaseSync(database)),
          (db) => Effect.sync(() => db.close()),
        );
        vi.mocked(copyFile).mockImplementationOnce(async (source, destination, flags) => {
          // Commit after the reader measured the WAL, while it is copying the base.
          writer.exec(
            "BEGIN; INSERT INTO notes SELECT 'n_zzzzzx',kind,author,'concurrent A',status,anchor,task,session,at,resolved_at,label FROM notes LIMIT 1; INSERT INTO notes SELECT 'n_zzzzzy',kind,author,'concurrent B',status,anchor,task,session,at,resolved_at,label FROM notes LIMIT 1; COMMIT",
          );
          await fsPromises.copyFile(source, destination, flags);
        });
        const first = yield* read;
        expect([["first"], ["concurrent A", "concurrent B", "first"]]).toContainEqual(
          Array.sort(
            Array.map(first, (n) => n.body),
            String.Order,
          ),
        );
        yield* store.addNote(Struct.assign(note, { body: "second" }));
        const updated = yield* read;
        expect(
          Array.sort(
            Array.map(updated, (n) => n.body),
            String.Order,
          ),
        ).toEqual(["concurrent A", "concurrent B", "first", "second"]);
      }).pipe(Effect.scoped, Effect.provide(TraceStore.layerAt(database)));
      const before = yield* fs.readDirectory(root);
      expect(before).toEqual(["cairn.db"]);
      const current = yield* read;
      expect(current).toHaveLength(4);
      const after = yield* fs.readDirectory(root);
      expect(after).toEqual(before);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30000,
);

it.live("reads a version-two notes database without migrating the source checkout", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const database = path.join(root, "cairn.db");
    const legacy = SqliteMigrator.layer({
      loader: SqliteMigrator.fromRecord({ "0001_init": init, "0002_notes": notes }),
    }).pipe(Layer.provideMerge(sqliteClient(database)));
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO notes (id, kind, author, body, status, anchor, at)
        VALUES ('n_zzzzzz', 'note', 'agent:test', 'legacy note', 'open', '/task/t2', '2026-11-29T00:00:00Z')`;
    }).pipe(Effect.provide(legacy));

    const before = yield* fs.readFile(database);
    const snapshot = yield* watchNotes(database);
    const rows = yield* snapshot;
    expect(rows).toMatchObject([{ id: "n_zzzzzz", body: "legacy note", label: null }]);
    const after = yield* fs.readFile(database);
    expect(after).toEqual(before);
    const files = yield* fs.readDirectory(root);
    expect(files).toEqual(["cairn.db"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const oneTask =
  '{"version":1,"feature":"product","baseBranch":"main","tasks":[{"branch":"plan/01-one","commits":[],"dependsOn":[],"files":[],"humanGate":{"required":false,"reasons":[]},"id":"t1","model":"sonnet","parent":null,"prdSections":["prd.product"],"reasoning":"high","sessions":[],"specSections":["spec.spec"],"status":"pending","title":"One","worktree":null}]}';
const runningLine = '{"ts":"2026-11-29T12:00:00.000Z","taskId":"t1","status":"running"}\n';

/** A temporary repository whose `.cairn/` builds a trace with one task. */
const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const dir = path.join(root, ".cairn");
  yield* fs.makeDirectory(dir);
  const file = (name: string) => path.join(dir, name);
  yield* fs.writeFileString(file("prd.md"), "# PRD {#prd.product}");
  yield* fs.writeFileString(file("spec.md"), "# Spec {#spec.spec}");
  yield* fs.writeFileString(file("manifest.json"), oneTask);
  return { root, file };
});

/** Runs `traceStream(root)` for the rest of the test's scope; `emitted` reads what it has emitted so far. */
const follow = Effect.fn(function* (root: string) {
  const emitted = yield* Ref.make<ReadonlyArray<Result.Result<Trace, TraceLoadError>>>([]);
  yield* traceStream(root).pipe(
    Stream.runForEach((result) => Ref.update(emitted, Array.append(result))),
    Effect.provide(Git.memory()),
    Effect.forkScoped,
  );
  const until = (count: number) =>
    Ref.get(emitted).pipe(
      Effect.repeat({
        until: (results) => Array.length(results) >= count,
        schedule: Schedule.spaced("20 millis"),
      }),
      Effect.timeout("10 seconds"),
    );
  return { emitted: Ref.get(emitted), until };
});

it.live(
  "a burst of watcher notifications within 100 ms gives at most two builds",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, file } = yield* repository;
      const dir = path.join(root, ".cairn");
      // The test drives the watcher on `.cairn` and counts how often the stream reads the manifest,
      // once per build, so neither real filesystem events nor the poll decide the count.
      const notifications = yield* Queue.unbounded<FileSystem.WatchEvent>();
      const watching = yield* Deferred.make<void>();
      const builds = yield* Ref.make(0);
      const observed = Struct.assign(fs, {
        watch: (target: string) =>
          target === dir
            ? Stream.unwrap(
                Effect.as(Deferred.succeed(watching, undefined), Stream.fromQueue(notifications)),
              )
            : Stream.never,
        readFileString: (target: string, encoding?: string) =>
          Effect.andThen(
            target === file("manifest.json") ? Ref.update(builds, Number.increment) : Effect.void,
            fs.readFileString(target, encoding),
          ),
      });
      const { emitted, until } = yield* follow(root).pipe(
        Effect.provideService(FileSystem.FileSystem, observed),
      );
      yield* until(1);
      yield* Deferred.await(watching);
      // Let the first poll's build finish before counting.
      yield* Effect.sleep("300 millis");
      const before = yield* Ref.get(builds);
      // A burst of appends, each a few milliseconds after the last and each reported by the watcher.
      yield* Effect.forEach(
        Array.range(1, 30),
        () =>
          fs
            .writeFileString(file("events.jsonl"), String.repeat(100)(runningLine), { flag: "a" })
            .pipe(
              Effect.andThen(Queue.offer(notifications, { _tag: "Update", path: "events.jsonl" })),
              Effect.andThen(Effect.sleep("3 millis")),
            ),
        { discard: true },
      );
      yield* until(2);
      yield* Effect.sleep("500 millis");
      const after = yield* Ref.get(builds);
      expect(after - before).toBeGreaterThanOrEqual(1);
      expect(after - before).toBeLessThanOrEqual(2);
      const results = yield* emitted;
      const last = Option.getOrThrow(Array.last(results));
      expect(
        Result.isSuccess(last) && Option.getOrThrow(Array.head(last.success.tasks)).status,
      ).toBe("running");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000,
);

it.live(
  "emits the first trace while git discovery never returns",
  () =>
    Effect.gen(function* () {
      const { root } = yield* repository;
      const hanging = ChildProcessSpawner.make(() => Effect.never);
      const { emitted, until } = yield* follow(root).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, hanging),
      );
      yield* until(1).pipe(Effect.timeout("1 second"), Effect.ignore);
      const results = yield* emitted;
      expect(Array.length(results)).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000,
);

it.live(
  "a touch that changes no content emits nothing",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { root, file } = yield* repository;
      yield* fs.writeFileString(file("events.jsonl"), runningLine);
      const { emitted, until } = yield* follow(root);
      yield* until(1);
      yield* Effect.sleep("300 millis");
      const now = yield* Clock.currentTimeMillis;
      yield* fs.utimes(file("events.jsonl"), now, now);
      yield* fs.writeFileString(file("manifest.json"), oneTask);
      // Long enough for the watchers' rebuild and one two-second poll.
      yield* Effect.sleep("2500 millis");
      const results = yield* emitted;
      expect(Array.length(results)).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000,
);

it.live(
  "watches the git common directory when .git is a file",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const { root } = yield* repository;
      const elsewhere = yield* fs.makeTempDirectoryScoped();
      const gitDir = path.join(elsewhere, "repo.git");
      const gitInit = yield* spawner.spawn(
        ChildProcess.make("git", ["init", "--quiet", `--separate-git-dir=${gitDir}`], {
          cwd: root,
        }),
      );
      const initCode = yield* gitInit.exitCode;
      expect(initCode).toBe(0);
      const watched = yield* Ref.make<ReadonlyArray<string>>([]);
      const observed = Struct.assign(fs, {
        watch: (target: string) =>
          Stream.unwrap(Effect.as(Ref.update(watched, Array.append(target)), fs.watch(target))),
      });
      const { until } = yield* follow(root).pipe(
        Effect.provideService(FileSystem.FileSystem, observed),
      );
      yield* until(1);
      const targets = yield* Ref.get(watched).pipe(
        Effect.repeat({
          until: (paths) => Array.length(paths) >= 4,
          schedule: Schedule.spaced("20 millis"),
        }),
        Effect.timeout("10 seconds"),
      );
      const common = yield* fs.realPath(gitDir);
      expect(targets).toEqual(
        expect.arrayContaining([
          path.join(common, "refs"),
          path.join(common, "packed-refs"),
          path.join(common, "HEAD"),
        ]),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000,
);
