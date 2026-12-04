import { copyFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";
import { type Backfill, type Manifest, NoteRecord, type Trace } from "@prddd/contract";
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
  SubscriptionRef,
} from "effect";
import { TestClock } from "effect/testing";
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

/** Waits, with no clock, until `ref` holds a value that `done` accepts. */
const waitFor = <A>(ref: SubscriptionRef.SubscriptionRef<A>, done: (value: A) => boolean) =>
  SubscriptionRef.changes(ref).pipe(Stream.filter(done), Stream.runHead, Effect.asVoid);

/**
 * Counts the stream's builds through the services it reads. A build starts by looking up `dir`, and
 * finishes reading its inputs when it asks git for the commits, after every file. A lookup of `dir`
 * while no build is reading starts one, so while the two counts are equal no build is reading.
 */
const counting = Effect.fn(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const builds = yield* SubscriptionRef.make({ finished: 0, started: 0 });
  const lstat = (target: string) =>
    Effect.andThen(
      target === dir
        ? SubscriptionRef.update(builds, (counts) =>
            counts.started === counts.finished
              ? Struct.assign(counts, { started: counts.started + 1 })
              : counts,
          )
        : Effect.void,
      fs.lstat(target),
    );
  const git = Layer.effect(
    Git,
    Effect.gen(function* () {
      const memory = yield* Git;
      return Git.of(
        Struct.assign(memory, {
          log: (manifest: Manifest, backfill: Backfill) =>
            memory
              .log(manifest, backfill)
              .pipe(
                Effect.ensuring(
                  SubscriptionRef.update(builds, (counts) =>
                    Struct.assign(counts, { finished: counts.finished + 1 }),
                  ),
                ),
              ),
        }),
      );
    }),
  ).pipe(Layer.provide(Git.memory()));
  return {
    fs: Struct.assign(fs, { lstat }),
    git,
    /** Waits until `count` builds have started. */
    started: (count: number) => waitFor(builds, ({ started }) => started >= count),
    /** Waits until no build is reading, and gives how many have started. */
    settled: waitFor(builds, ({ finished, started }) => finished === started).pipe(
      Effect.andThen(SubscriptionRef.get(builds)),
      Effect.map(Struct.get("started")),
    ),
  };
});

/** Runs `traceStream(root)` for the rest of the test's scope; `emitted` reads what it has emitted so far. */
const follow = Effect.fn(function* (root: string, git: Layer.Layer<Git> = Git.memory()) {
  const emitted = yield* SubscriptionRef.make<ReadonlyArray<Result.Result<Trace, TraceLoadError>>>(
    [],
  );
  yield* traceStream(root).pipe(
    Stream.runForEach((result) => SubscriptionRef.update(emitted, Array.append(result))),
    Effect.provide(git),
    Effect.forkScoped,
  );
  const until = (count: number) => waitFor(emitted, (results) => Array.length(results) >= count);
  return { emitted: SubscriptionRef.get(emitted), until };
});

/** The status of the first task in an emitted trace; the error's message for a failure. */
const firstStatus = (result: Result.Result<Trace, TraceLoadError>) =>
  Result.match(result, {
    onFailure: (error) => error.message,
    onSuccess: (trace) => Option.getOrThrow(Array.head(trace.tasks)).status,
  });

/**
 * A filesystem whose watcher on `dir` is `notifications`, and every other watcher silent, so the
 * test decides each trigger the stream takes. `watching` completes once the stream has subscribed,
 * `delivered` counts the notifications it has taken.
 */
const driven = Effect.fn(function* (dir: string) {
  const notifications = yield* Queue.unbounded<FileSystem.WatchEvent>();
  const watching = yield* Deferred.make<void>();
  const delivered = yield* SubscriptionRef.make(0);
  const watch = (target: string) =>
    target === dir
      ? Stream.unwrap(
          Effect.as(
            Deferred.succeed(watching, undefined),
            Stream.fromQueue(notifications).pipe(
              Stream.tap(() => SubscriptionRef.update(delivered, Number.increment)),
            ),
          ),
        )
      : Stream.never;
  /** Hands the stream one notification and returns once it has taken it. */
  const notify = Effect.gen(function* () {
    const taken = yield* SubscriptionRef.get(delivered);
    yield* Queue.offer(notifications, { _tag: "Update", path: "events.jsonl" });
    yield* waitFor(delivered, (count) => count > taken);
  });
  return { notify, watch, watching: Deferred.await(watching) };
});

// The tests below run on the TestClock, which moves only when a test adjusts it, so the debounce
// and the two-second poll fire when the test says and never because the machine is slow. Each test
// waits for the first trace and for the watcher to subscribe, and keeps the clock short of two
// seconds unless it means the poll to fire.
it.effect(
  "a burst of watcher notifications inside the debounce window gives one build",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, file } = yield* repository;
      yield* fs.writeFileString(file("events.jsonl"), "");
      const dir = path.join(root, ".cairn");
      const counted = yield* counting(dir);
      const { notify, watch, watching } = yield* driven(dir);
      const { emitted, until } = yield* follow(root, counted.git).pipe(
        Effect.provideService(FileSystem.FileSystem, Struct.assign(counted.fs, { watch })),
      );
      yield* until(1);
      yield* watching;
      // A burst of appends 5 ms apart, each reported by the watcher and taken by the stream before
      // the clock moves on. Every gap is shorter than the debounce and longer than a millisecond.
      yield* Effect.forEach(
        Array.range(1, 30),
        (count) =>
          fs
            .writeFileString(file("events.jsonl"), String.repeat(100)(runningLine), { flag: "a" })
            .pipe(
              Effect.andThen(notify),
              Effect.andThen(count < 30 ? TestClock.adjust("5 millis") : Effect.void),
            ),
        { discard: true },
      );
      // Nothing is due until 100 ms after the last notification.
      yield* TestClock.adjust("99 millis");
      const quiet = yield* emitted;
      expect(Array.map(quiet, firstStatus)).toEqual(["pending"]);
      yield* TestClock.adjust("1 millis");
      yield* until(2);
      const burstTrace = yield* emitted;
      expect(Array.map(burstTrace, firstStatus)).toEqual(["pending", "running"]);
      // Past every debounce the burst started and short of the poll, once no build is reading, the
      // stream has nothing left to do for the burst: a second build for it would have started.
      yield* TestClock.adjust("1500 millis");
      const total = yield* counted.settled;
      expect(total).toBe(2);
      const results = yield* emitted;
      expect(Array.length(results)).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000,
);

it.effect(
  "emits the first trace while git discovery never returns",
  () =>
    Effect.gen(function* () {
      const { root } = yield* repository;
      const hanging = ChildProcessSpawner.make(() => Effect.never);
      const { emitted, until } = yield* follow(root).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, hanging),
      );
      // The clock never moves, so the discovery's two-second timeout never fires: the first trace
      // must come while git is still being asked.
      yield* until(1);
      const results = yield* emitted;
      expect(Array.length(results)).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000,
);

it.effect(
  "a touch that changes no content emits nothing",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, file } = yield* repository;
      yield* fs.writeFileString(file("events.jsonl"), runningLine);
      const dir = path.join(root, ".cairn");
      const counted = yield* counting(dir);
      const { notify, watch, watching } = yield* driven(dir);
      const { emitted, until } = yield* follow(root, counted.git).pipe(
        Effect.provideService(FileSystem.FileSystem, Struct.assign(counted.fs, { watch })),
      );
      // The first build has emitted, so it read the files before the touch.
      yield* until(1);
      yield* watching;
      const now = yield* Clock.currentTimeMillis;
      yield* fs.utimes(file("events.jsonl"), now, now);
      yield* fs.writeFileString(file("manifest.json"), oneTask);
      // The watcher reports the touch, and the build it debounces reads the touched files. A second
      // notification's build starts only after that one has emitted whatever it would.
      yield* notify;
      yield* TestClock.adjust("100 millis");
      yield* counted.started(2);
      yield* notify;
      yield* TestClock.adjust("100 millis");
      yield* counted.started(3);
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
