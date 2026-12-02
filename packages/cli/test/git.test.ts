import {
  Event,
  Manifest,
  SessionId,
  Sha,
  SpecSectionId,
  TaskId,
  defaultConfig,
} from "@prddd/contract";
import type { GitCommit } from "@prddd/core/derive";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  Context,
  DateTime,
  Effect,
  FileSystem,
  HashMap,
  HashSet,
  Layer,
  Match,
  Option,
  Order,
  Path,
  Record,
  Ref,
  Schema,
  Stream,
  String,
  Struct,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { liveOf } from "../src/api.ts";
import * as GitLive from "../src/git-live.ts";
import { Git, GitError, GitHistory, assemble, mergeSubject, patchOf } from "../src/git.ts";
import type { Authored } from "../src/git.ts";

const SESSION = SessionId.make("s_abc123");
const SECTION = SpecSectionId.make("spec.status.derivation");
const TASKS = ["t1", "t2"] as const;
type Task = (typeof TASKS)[number];
const branchOf = (task: string) => `cairn-mvp/00-${task}`;

/** Two stacked tasks, t2 on t1, and t3, which never gets a branch. */
const manifest = Schema.decodeSync(Manifest)({
  baseBranch: "main",
  feature: "cairn-mvp",
  tasks: Array.map(
    Array.make({ id: "t1", parent: null }, { id: "t2", parent: "t1" }, { id: "t3", parent: null }),
    ({ id, parent }) => ({
      branch: branchOf(id),
      commits: [],
      dependsOn: [],
      files: [],
      humanGate: { reasons: [], required: false },
      id,
      model: "sonnet",
      parent,
      prdSections: ["prd.orchestrator-contract"],
      reasoning: "low",
      sessions: [],
      specSections: [SECTION],
      status: "pending",
      title: id,
      worktree: null,
    }),
  ),
  version: 1,
});

/** Runs git and returns its stdout. A non-zero exit is a defect: the test wrote the command. */
const git = Effect.fn("git")(function* (directory: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make("git", args, { cwd: directory }));
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return exitCode === 0
        ? String.trim(stdout)
        : yield* Effect.die(`git ${Array.join(args, " ")} exited ${exitCode}: ${stderr}`);
    }),
  ).pipe(Effect.orDie);
});

/** The commit message an orchestrator writes: the subject, then whichever trailers it has. */
const messageOf = (authored: Omit<Authored, "files">) =>
  Array.join(
    Array.appendAll(
      [authored.subject],
      Array.match(
        Array.flatten([
          Array.map(
            Option.toArray(Option.fromNullOr(authored.taskId)),
            (id) => `Cairn-Task: ${id}`,
          ),
          Array.map(authored.sections, (section) => `Cairn-Section: ${section}`),
          Array.map(
            Option.toArray(Option.fromNullOr(authored.session)),
            (id) => `Cairn-Session: ${id}`,
          ),
        ]),
        { onEmpty: () => [], onNonEmpty: (lines) => ["", Array.join(lines, "\n")] },
      ),
    ),
    "\n",
  );

class Directory extends Context.Service<Directory, string>()("test/Directory") {}

/** A temporary repository with one empty commit on `main`. */
const TempRepository = Layer.effect(
  Directory,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    yield* Effect.forEach(
      [
        ["init", "--quiet", "--initial-branch=main"],
        ["config", "user.name", "Test"],
        ["config", "user.email", "test@example.com"],
        ["config", "commit.gpgsign", "false"],
        ["commit", "--quiet", "--allow-empty", "-m", "Initial commit"],
      ],
      (args) => git(directory, args),
      { discard: true },
    );
    return directory;
  }),
);

/**
 * `GitHistory` done by git: what `Git.memory` keeps, made in the temporary repository. Each commit
 * writes its subject into its files, so it changes every file it names.
 */
const GitWrites = Layer.effect(
  GitHistory,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* Directory;
    // Captured in the layer and run on each call, so it keeps only the spawner and not the layer's
    // Scope, which would hold each call's process open until the layer closed.
    const services = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner>().pipe(
      Effect.map(Context.pick(ChildProcessSpawner.ChildProcessSpawner)),
    );
    const run = (...args: ReadonlyArray<string>) =>
      git(directory, args).pipe(Effect.provideContext(services));
    const head = Effect.map(run("rev-parse", "HEAD"), (sha) => Sha.make(sha));
    const write = (file: string, content: string) =>
      Effect.andThen(
        fs.makeDirectory(path.dirname(path.join(directory, file)), { recursive: true }),
        fs.writeFileString(path.join(directory, file), content),
      ).pipe(Effect.orDie);
    return GitHistory.of({
      branch: (name, from) => Effect.asVoid(run("branch", name, from)),
      commit: (branch, authored) =>
        Effect.gen(function* () {
          yield* run("switch", "--quiet", branch);
          yield* Effect.forEach(authored.files, (file) => write(file, `${authored.subject}\n`), {
            discard: true,
          });
          yield* run("add", "--all");
          yield* run("commit", "--quiet", "--allow-empty", "-m", messageOf(authored));
          return yield* head;
        }),
      merge: (branch, into) =>
        Effect.gen(function* () {
          yield* run("switch", "--quiet", into);
          yield* run("merge", "--quiet", "-X", "theirs", "-m", mergeSubject(branch), branch);
          return yield* head;
        }),
      squash: (branch, into, authored) =>
        Effect.gen(function* () {
          yield* run("switch", "--quiet", into);
          yield* run("merge", "--quiet", "--squash", "-X", "theirs", branch);
          yield* run("commit", "--quiet", "--allow-empty", "-m", messageOf(authored));
          return yield* head;
        }),
    });
  }),
);

const LiveGit = Layer.unwrap(
  Effect.gen(function* () {
    const directory = yield* Directory;
    return GitLive.layer(directory);
  }),
);

/** The live `Git` layer and git's own writes, over one temporary repository. */
const live = Layer.merge(GitWrites, LiveGit).pipe(
  Layer.provide(TempRepository),
  Layer.provideMerge(NodeServices.layer),
);

const trailers = (task: Task, subject: string): Omit<Authored, "files"> => ({
  sections: [SECTION],
  session: SESSION,
  subject,
  taskId: TaskId.make(task),
});

const Op = Schema.Union([
  Schema.TaggedStruct("Commit", {
    files: Schema.Array(Schema.Literals(["a.txt", "src/b.ts", "db/migrations/café 1.sql"])),
    task: Schema.Literals(TASKS),
    trailered: Schema.Boolean,
  }),
  Schema.TaggedStruct("Merge", { task: Schema.Literals(TASKS) }),
  Schema.TaggedStruct("Squash", { task: Schema.Literals(TASKS) }),
]);
type Op = typeof Op.Type;

/** A commit with every sha replaced by the subject of the commit it names, so two repositories compare. */
interface Named extends Omit<GitCommit, "parents" | "sha"> {
  readonly parents: ReadonlyArray<string>;
}

/**
 * Plays `ops` as an orchestrator would: a task's branch starts at its parent's head the first time
 * the task does anything. Returns the subject of each commit it made, by sha.
 */
const perform = Effect.fn("perform")(function* (ops: ReadonlyArray<Op>) {
  const history = yield* GitHistory;
  const names = yield* Ref.make(HashMap.empty<Sha, string>());
  const started = yield* Ref.make(HashSet.empty<Task>());
  const named = (subject: string) => (sha: Sha) =>
    Ref.update(names, (all) => (HashMap.has(all, sha) ? all : HashMap.set(all, sha, subject)));
  const start = (task: Task): Effect.Effect<void> =>
    Effect.gen(function* () {
      const already = yield* Ref.get(started);
      if (HashSet.has(already, task)) {
        return;
      }
      yield* Ref.update(started, HashSet.add(task));
      const from = task === "t2" ? Option.some<Task>("t1") : Option.none<Task>();
      yield* Effect.forEach(Option.toArray(from), start, { discard: true });
      yield* history
        .branch(branchOf(task), Option.match(from, { onNone: () => "main", onSome: branchOf }))
        .pipe(Effect.orDie);
    });
  yield* Effect.forEach(
    ops,
    (op, n) => {
      const kind = Match.valueTags(op, {
        Commit: () => "Commit",
        Merge: () => "Merge",
        Squash: () => "Squash",
      });
      const subject = `${kind} ${n}`;
      return Effect.andThen(
        start(op.task),
        Match.valueTags(op, {
          Commit: ({ files, task, trailered }) =>
            history.commit(
              branchOf(task),
              trailered
                ? Struct.assign(trailers(task, subject), { files })
                : { files, sections: [], session: null, subject, taskId: null },
            ),
          Merge: ({ task }) => history.merge(branchOf(task), "main"),
          Squash: ({ task }) => history.squash(branchOf(task), "main", trailers(task, subject)),
        }).pipe(Effect.flatMap(named(subject)), Effect.orDie),
      );
    },
    { discard: true },
  );
  return yield* Ref.get(names);
});

/** What `Git.log` reads after `ops`, by subject, sorted. */
const play = Effect.fn("play")(function* (ops: ReadonlyArray<Op>) {
  const all = yield* perform(ops);
  const log = yield* Git.use((reader) => reader.log(manifest));
  const nameOf = (sha: Sha) => Option.getOrElse(HashMap.get(all, sha), () => "Initial commit");
  return Array.sort(
    Array.map(log, (commit): Named =>
      Struct.assign(Struct.omit(commit, ["parents", "sha"]), {
        parents: Array.map(commit.parents, nameOf),
      }),
    ),
    Order.mapInput(Order.String, ({ subject }: Named) => subject),
  );
});

it.effect.prop(
  "the in-memory layer reads the same history git does",
  [Schema.Array(Op).check(Schema.isMaxLength(8))],
  ([ops]) =>
    Effect.gen(function* () {
      const fromGit = yield* play(ops).pipe(Effect.provide(live));
      const fromMemory = yield* play(ops).pipe(Effect.provide(Git.memory()));
      expect(fromMemory).toStrictEqual(fromGit);
    }),
  { arbitrary: { runs: 12 }, timeout: 60_000 },
);

type Commit = Extract<Op, { readonly _tag: "Commit" }>;

const commitOn = (task: Task, files: Commit["files"], trailered: boolean): Op => ({
  _tag: "Commit",
  files,
  task,
  trailered,
});

/** What `Git.log` lists after `ops`, in the order it lists them. */
const logged = Effect.fn("logged")(function* (ops: ReadonlyArray<Op>) {
  yield* perform(ops);
  return yield* Git.use((reader) => reader.log(manifest));
});

/** The subjects of the commits `log` lists after one of their own parents. */
const afterAParent = (log: ReadonlyArray<GitCommit>): ReadonlyArray<string> =>
  Array.map(
    Array.filter(log, (commit, n) =>
      Array.some(Array.take(log, n), (earlier) => Array.contains(commit.parents, earlier.sha)),
    ),
    ({ subject }) => subject,
  );

it.effect(
  "log lists a task's commit before the commit below it on its parent's branch, in both layers",
  () =>
    Effect.gen(function* () {
      const ops = [commitOn("t1", ["a.txt"], true), commitOn("t2", ["src/b.ts"], true)];
      const fromGit = yield* logged(ops).pipe(Effect.provide(live));
      const fromMemory = yield* logged(ops).pipe(Effect.provide(Git.memory()));
      expect(Array.map(fromGit, ({ subject }) => subject)).toStrictEqual(["Commit 1", "Commit 0"]);
      expect(Array.map(fromMemory, ({ subject }) => subject)).toStrictEqual([
        "Commit 1",
        "Commit 0",
      ]);
    }),
  60_000,
);

const shaAt = (n: number) => Sha.make(String.repeat(40)(`${n}`));

/** The commit numbered `n` as one `git log` prints it, carrying t1's trailer. */
const entry = (n: number, parents: ReadonlyArray<number>) => ({
  files: [],
  parents: Array.map(parents, shaAt),
  sections: [],
  session: null,
  sha: shaAt(n),
  subject: `Commit ${n}`,
  taskId: TaskId.make("t1"),
});

it("a commit the ordering walk does not hold, made while the log was read, is listed as the newest", () => {
  const log = assemble(
    HashSet.empty(),
    [{ branch: branchOf("t1"), commits: [entry(1, []), entry(3, [2]), entry(2, [1])] }],
    [],
    [shaAt(2), shaAt(1)],
    HashSet.empty(),
  );
  expect(Array.map(log, ({ subject }) => subject)).toStrictEqual([
    "Commit 3",
    "Commit 2",
    "Commit 1",
  ]);
});

/** The subjects `Git.log` lists for a commit on main with no trailer, recorded for t1 and not. */
const beforeTrailers = Effect.gen(function* () {
  const history = yield* GitHistory;
  const sha = yield* history.commit("main", {
    files: ["a.txt"],
    sections: [],
    session: null,
    subject: "Before trailers",
    taskId: null,
  });
  const recorded = Struct.evolve(manifest, {
    tasks: Array.map((task) => (task.id === "t1" ? Struct.assign(task, { commits: [sha] }) : task)),
  });
  const reader = yield* Git;
  const [kept, unrecorded] = yield* Effect.all([reader.log(recorded), reader.log(manifest)]);
  return {
    kept: Array.map(kept, Struct.pick(["branch", "onBase", "subject", "taskId"])),
    unrecorded: Array.map(unrecorded, ({ subject }) => subject),
  };
});

it.effect(
  "log lists a commit with no trailer that the manifest records and the base reaches, in both layers",
  () =>
    Effect.gen(function* () {
      const expected = {
        kept: [{ branch: null, onBase: true, subject: "Before trailers", taskId: null }],
        unrecorded: [],
      };
      const fromGit = yield* beforeTrailers.pipe(Effect.provide(live));
      const fromMemory = yield* beforeTrailers.pipe(Effect.provide(Git.memory()));
      expect(fromGit).toStrictEqual(expected);
      expect(fromMemory).toStrictEqual(expected);
    }),
  60_000,
);

it.effect.prop(
  "log lists every commit before its parents, in both layers",
  [Schema.Array(Op).check(Schema.isMaxLength(8))],
  ([ops]) =>
    Effect.gen(function* () {
      const fromGit = yield* logged(ops).pipe(Effect.provide(live));
      const fromMemory = yield* logged(ops).pipe(Effect.provide(Git.memory()));
      expect(afterAParent(fromGit)).toStrictEqual([]);
      expect(afterAParent(fromMemory)).toStrictEqual([]);
    }),
  { arbitrary: { runs: 12 }, timeout: 60_000 },
);

/** What each layer reads after `ops`: git's first, then the in-memory layer's. */
const inBoth = (ops: ReadonlyArray<Op>) =>
  Effect.all([play(ops).pipe(Effect.provide(live)), play(ops).pipe(Effect.provide(Git.memory()))]);

it.effect("a task branch is read from its parent's branch, with its trailers and files", () =>
  Effect.gen(function* () {
    const logs = yield* inBoth([
      commitOn("t1", ["src/b.ts", "db/migrations/café 1.sql"], true),
      commitOn("t2", ["a.txt"], false),
    ]);
    expect(logs).toStrictEqual(
      Array.replicate(
        [
          {
            branch: "cairn-mvp/00-t1",
            files: ["db/migrations/café 1.sql", "src/b.ts"],
            onBase: false,
            parents: ["Initial commit"],
            sections: [SECTION],
            session: SESSION,
            subject: "Commit 0",
            taskId: "t1",
          },
          {
            branch: "cairn-mvp/00-t2",
            files: ["a.txt"],
            onBase: false,
            parents: ["Commit 0"],
            sections: [],
            session: null,
            subject: "Commit 1",
            taskId: null,
          },
        ],
        2,
      ),
    );
  }),
);

const landing = (commit: Named) =>
  Struct.pick(commit, ["branch", "files", "onBase", "parents", "subject"]);

it.effect(
  "a squash merge is a commit only the base shows; a merge puts the branch on the base",
  () =>
    Effect.gen(function* () {
      const logs = yield* inBoth([
        commitOn("t1", ["src/b.ts"], true),
        commitOn("t1", ["a.txt"], true),
        { _tag: "Squash", task: "t1" },
        commitOn("t1", ["a.txt"], true),
        { _tag: "Merge", task: "t1" },
      ]);
      expect(Array.map(logs, Array.map(landing))).toStrictEqual(
        Array.replicate(
          [
            {
              branch: null,
              files: ["src/b.ts"],
              onBase: true,
              parents: ["Initial commit"],
              subject: "Commit 0",
            },
            {
              branch: null,
              files: ["a.txt"],
              onBase: true,
              parents: ["Commit 0"],
              subject: "Commit 1",
            },
            {
              branch: null,
              files: ["a.txt"],
              onBase: true,
              parents: ["Commit 1"],
              subject: "Commit 3",
            },
            {
              branch: null,
              files: ["a.txt", "src/b.ts"],
              onBase: true,
              parents: ["Initial commit"],
              subject: "Squash 2",
            },
          ],
          2,
        ),
      );
    }),
);

it.effect(
  "a merge fast-forwards, and a stacked branch on the base is still read from its parent",
  () =>
    Effect.gen(function* () {
      const logs = yield* inBoth([
        commitOn("t1", ["src/b.ts"], true),
        commitOn("t2", ["a.txt"], true),
        { _tag: "Merge", task: "t2" },
        { _tag: "Squash", task: "t1" },
      ]);
      expect(Array.map(logs, Array.map(landing))).toStrictEqual(
        Array.replicate(
          [
            {
              branch: null,
              files: ["src/b.ts"],
              onBase: true,
              parents: ["Initial commit"],
              subject: "Commit 0",
            },
            {
              branch: "cairn-mvp/00-t2",
              files: ["a.txt"],
              onBase: true,
              parents: ["Commit 0"],
              subject: "Commit 1",
            },
            { branch: null, files: [], onBase: true, parents: ["Commit 1"], subject: "Squash 3" },
          ],
          2,
        ),
      );
    }),
);

it.effect("a base branch git does not have is an error, in both layers", () =>
  Effect.gen(function* () {
    const missing = Struct.assign(manifest, { baseBranch: "trunk" });
    const read = Git.use((reader) => reader.log(missing)).pipe(Effect.flip);
    const [fromGit, fromMemory] = yield* Effect.all([
      read.pipe(Effect.provide(live)),
      read.pipe(Effect.provide(Git.memory())),
    ]);
    expect(Array.map([fromGit, fromMemory], Schema.is(GitError))).toStrictEqual([true, true]);
    expect(fromGit.exitCode).toBe(128);
  }),
);

/** The files of each commit `Git.history` reads from `main` after `ops`, newest first. */
const filesAfter = (ops: ReadonlyArray<Op>, n: number) =>
  Effect.andThen(
    perform(ops),
    Git.use((reader) => reader.history("main", n)),
  ).pipe(Effect.map(Array.map(({ files }) => files)));

const filesInBoth = (ops: ReadonlyArray<Op>, n: number) =>
  Effect.all([
    filesAfter(ops, n).pipe(Effect.provide(live)),
    filesAfter(ops, n).pipe(Effect.provide(Git.memory())),
  ]);

it.effect("history lists the files of the last n commits on the base, newest first", () =>
  Effect.gen(function* () {
    const ops: ReadonlyArray<Op> = [
      commitOn("t1", ["src/b.ts", "db/migrations/café 1.sql"], true),
      commitOn("t1", ["a.txt"], true),
      { _tag: "Squash", task: "t1" },
      commitOn("t1", ["a.txt"], true),
      { _tag: "Squash", task: "t1" },
    ];
    const everything = [["a.txt"], ["a.txt", "db/migrations/café 1.sql", "src/b.ts"], []];
    const all = yield* filesInBoth(ops, 10);
    const two = yield* filesInBoth(ops, 2);
    const one = yield* filesInBoth(ops, 1);
    expect(all).toStrictEqual([everything, everything]);
    expect(two).toStrictEqual([Array.take(everything, 2), Array.take(everything, 2)]);
    expect(one).toStrictEqual([[["a.txt"]], [["a.txt"]]]);
  }),
);

it.effect("history reads no commit that only a task branch has", () =>
  Effect.gen(function* () {
    const [fromGit, fromMemory] = yield* filesInBoth([commitOn("t1", ["a.txt"], true)], 10);
    expect(fromGit).toStrictEqual([[]]);
    expect(fromMemory).toStrictEqual([[]]);
  }),
);

it.effect.prop(
  "the in-memory layer reads the same files from the base that git does",
  [Schema.Array(Op).check(Schema.isMaxLength(8))],
  ([ops]) =>
    Effect.gen(function* () {
      const [fromGit, fromMemory] = yield* filesInBoth(ops, 100);
      // Commits made in the same second can come in either order after a merge.
      const order = Order.mapInput(Order.String, Array.join(","));
      const sorted = (files: ReadonlyArray<ReadonlyArray<string>>) => Array.sort(files, order);
      expect(sorted(fromMemory)).toStrictEqual(sorted(fromGit));
    }),
  { arbitrary: { runs: 12 }, timeout: 60_000 },
);

it.effect("history of a base branch git does not have is an error, in both layers", () =>
  Effect.gen(function* () {
    const read = Git.use((reader) => reader.history("trunk", 10)).pipe(Effect.flip);
    const [fromGit, fromMemory] = yield* Effect.all([
      read.pipe(Effect.provide(live)),
      read.pipe(Effect.provide(Git.memory())),
    ]);
    expect(Array.map([fromGit, fromMemory], Schema.is(GitError))).toStrictEqual([true, true]);
    expect(fromGit.exitCode).toBe(128);
  }),
);

/** The commits that changed `path` after `ops`, newest first, and what `path` held at each, by subject. */
const revisionsAfter = (ops: ReadonlyArray<Op>, path: string, limit: number) =>
  Effect.gen(function* () {
    const names = yield* perform(ops);
    const reader = yield* Git;
    const revisions = yield* reader.revisionsOf(path, limit);
    const contents = yield* Effect.forEach(revisions, (sha) => reader.fileAt(path, sha));
    const nameOf = (sha: Sha) => Option.getOrElse(HashMap.get(names, sha), () => sha);
    // Git's commits write their subject into a file; the in-memory layer's write their sha.
    const writerOf = (content: string) =>
      Option.match(Schema.decodeOption(Sha)(content), {
        onNone: () => String.trim(content),
        onSome: nameOf,
      });
    return { contents: Array.map(contents, writerOf), revisions: Array.map(revisions, nameOf) };
  }).pipe(Effect.orDie);

it.effect("revisionsOf lists the commits that changed a path, and fileAt reads it at each", () =>
  Effect.gen(function* () {
    const ops: ReadonlyArray<Op> = [
      commitOn("t1", ["a.txt"], true),
      commitOn("t1", ["src/b.ts"], true),
      commitOn("t1", ["a.txt"], true),
      { _tag: "Merge", task: "t1" },
    ];
    const both = (limit: number) =>
      Effect.all([
        revisionsAfter(ops, "a.txt", limit).pipe(Effect.provide(live)),
        revisionsAfter(ops, "a.txt", limit).pipe(Effect.provide(Git.memory())),
      ]);
    const all = yield* both(10);
    const one = yield* both(1);
    const everything = { contents: ["Commit 2", "Commit 0"], revisions: ["Commit 2", "Commit 0"] };
    expect(all).toStrictEqual([everything, everything]);
    const newest = { contents: ["Commit 2"], revisions: ["Commit 2"] };
    expect(one).toStrictEqual([newest, newest]);
  }),
);

it.effect("fileAt of a path the revision does not have is an error, in both layers", () =>
  Effect.gen(function* () {
    const read = Git.use((reader) => reader.fileAt("missing.txt", "main")).pipe(Effect.flip);
    const [fromGit, fromMemory] = yield* Effect.all([
      read.pipe(Effect.provide(live)),
      read.pipe(Effect.provide(Git.memory())),
    ]);
    expect(Array.map([fromGit, fromMemory], Schema.is(GitError))).toStrictEqual([true, true]);
    expect(fromGit.exitCode).toBe(128);
  }),
);

/** `live` with the temporary repository's directory, for a test that runs git there itself. */
const liveWithDirectory = Layer.merge(GitWrites, LiveGit).pipe(
  Layer.provideMerge(TempRepository),
  Layer.provideMerge(NodeServices.layer),
);

it.effect(
  "changedFiles and patch read a branch's commits since it left the base, in both layers",
  () =>
    Effect.gen(function* () {
      const read = Effect.andThen(
        perform([commitOn("t1", ["src/b.ts", "a.txt"], true), commitOn("t1", ["a.txt"], true)]),
        Git.use((reader) =>
          Effect.all([
            reader.changedFiles(branchOf("t1"), "main"),
            Effect.map(
              reader.patch(branchOf("t1"), "main"),
              Array.map(({ file }) => file),
            ),
          ]),
        ),
      );
      const [fromGit, fromMemory] = yield* Effect.all([
        read.pipe(Effect.provide(live)),
        read.pipe(Effect.provide(Git.memory())),
      ]);
      expect(fromGit).toStrictEqual([
        ["a.txt", "src/b.ts"],
        ["a.txt", "src/b.ts"],
      ]);
      expect(fromMemory).toStrictEqual(fromGit);
    }),
);

it.effect(
  "in the worktree that has the branch, changedFiles and patch add its uncommitted changes",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* Directory;
        yield* perform([commitOn("t1", ["a.txt"], true)]);
        yield* git(directory, ["switch", "--quiet", "main"]);
        const scratch = yield* fs.makeTempDirectoryScoped();
        const worktree = path.join(scratch, "wt");
        yield* git(directory, ["worktree", "add", "--quiet", worktree, branchOf("t1")]);
        yield* fs.writeFileString(path.join(worktree, "a.txt"), "Commit 0\nmore\n");
        yield* fs.writeFileString(path.join(worktree, "new.txt"), "new\n");
        const reader = yield* Git;
        const files = yield* reader.changedFiles(branchOf("t1"), "main");
        const patch = yield* reader.patch(branchOf("t1"), "main");
        expect(files).toStrictEqual(["a.txt", "new.txt"]);
        expect(patch).toStrictEqual([
          { added: 2, file: "a.txt", hunks: [{ count: 0, start: 0 }], removed: 0 },
          { added: 0, file: "new.txt", hunks: [{ count: 0, start: 0 }], removed: 0 },
        ]);
      }),
    ).pipe(Effect.provide(liveWithDirectory)),
);

it("patchOf reads each file's hunks in base lines, with what they add and remove", () => {
  const diff = Array.join(
    [
      "diff --git a/src/lint.ts b/src/lint.ts",
      "index 1111111..2222222 100644",
      "--- a/src/lint.ts",
      "+++ b/src/lint.ts",
      "@@ -40,3 +40,5 @@ export const lint = () => {",
      "-a",
      "+b",
      "@@ -80 +82,0 @@",
      "-c",
      "diff --git a/gone.ts b/gone.ts",
      "deleted file mode 100644",
      "--- a/gone.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "diff --git a/logo.png b/logo.png",
      "Binary files a/logo.png and b/logo.png differ",
      "diff --git a/has space.ts b/has space.ts",
      "--- a/has space.ts\t",
      "+++ b/has space.ts\t",
      "@@ -3 +3 @@",
      'diff --git "a/has\\"quote.ts" "b/has\\"quote.ts"',
      '--- "a/has\\"quote.ts"',
      '+++ "b/has\\"quote.ts"',
      "@@ -1 +1 @@",
      "",
    ],
    "\n",
  );
  expect(patchOf(diff)).toStrictEqual([
    {
      added: 5,
      file: "src/lint.ts",
      hunks: [
        { count: 3, start: 40 },
        { count: 1, start: 80 },
      ],
      removed: 4,
    },
    { added: 0, file: "gone.ts", hunks: [{ count: 2, start: 1 }], removed: 2 },
    { added: 0, file: "logo.png", hunks: [], removed: 0 },
    { added: 1, file: "has space.ts", hunks: [{ count: 1, start: 3 }], removed: 1 },
    { added: 1, file: 'has"quote.ts', hunks: [{ count: 1, start: 1 }], removed: 1 },
  ]);
});

/** A status line of `events.jsonl`, `second` seconds after the epoch. */
const statusEvent = (taskId: string, status: string, second: number) =>
  Schema.decodeUnknownSync(Event)({
    status,
    taskId,
    ts: DateTime.formatIso(DateTime.makeUnsafe(second * 1000)),
  });

it.effect(
  "liveOf reads each task that ran and has not finished, even after an event the machine ignores",
  () =>
    Effect.gen(function* () {
      yield* perform([commitOn("t1", ["a.txt"], true), commitOn("t2", ["src/b.ts"], true)]);
      const read = yield* liveOf({
        config: defaultConfig,
        events: [
          statusEvent("t1", "running", 1),
          statusEvent("t1", "pending", 2),
          statusEvent("t2", "running", 1),
          statusEvent("t2", "done", 2),
        ],
        manifest,
      });
      expect(read.changed).toStrictEqual({ t1: ["a.txt"] });
      expect(Record.keys(read.patches)).toStrictEqual(["t1"]);
      expect(Array.length(read.history)).toBeGreaterThan(0);
    }).pipe(Effect.provide(Git.memory())),
);
