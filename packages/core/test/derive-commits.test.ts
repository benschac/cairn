import { Backfill, Event, EventStatus, Manifest, Sha, emptyBackfill } from "@prddd/contract";
import type { Actor, TraceWarningKind } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, DateTime, Option, Predicate, Record, Schema, String, Struct, pipe } from "effect";

import { GitCommit, derive } from "../src/derive.ts";
import type { Derived, DerivedTask } from "../src/derive.ts";
import type { GateConfig } from "../src/gates.ts";

const MIGRATION = "db/migrations/001-init.sql";
const INFRA = "infra/main.tf";
const PLAIN = "packages/core/src/plain.ts";
const config: GateConfig = { humanPaths: ["**/migrations/**", "infra/**"] };
/** Which `config.humanPaths` pattern each generated file matches, written out by hand. */
const PATTERN_OF: Record.ReadonlyRecord<string, string> = {
  [INFRA]: "infra/**",
  [MIGRATION]: "**/migrations/**",
};

const task = (id: string, parent: string | null, gated: boolean) => ({
  branch: `cairn-mvp/0${String.slice(1)(id)}-task`,
  dependsOn: Option.match(Option.fromNullOr(parent), { onNone: () => [], onSome: (p) => [p] }),
  files: [`packages/core/src/${id}.ts`],
  humanGate: { reasons: gated ? ["tag:human"] : [], required: gated },
  id,
  model: "sonnet",
  parent,
  prdSections: ["prd.orchestrator-contract"],
  reasoning: "low",
  specSections: [`spec.status.task-${id}`],
  title: `Task ${id}`,
  worktree: null,
});

/** A stack t1 <- t2 <- t3 and t4 on a stack of its own. The plan gates only `gatedTask`. */
const manifestWith = (gatedTask: string | null) =>
  Schema.decodeUnknownSync(Manifest)({
    baseBranch: "main",
    feature: "cairn-mvp",
    tasks: [
      task("t1", null, gatedTask === "t1"),
      task("t2", "t1", gatedTask === "t2"),
      task("t3", "t2", gatedTask === "t3"),
      task("t4", null, gatedTask === "t4"),
    ],
    version: 1,
  });
const manifest = manifestWith(null);
const IDS = ["t1", "t2", "t3", "t4"] as const;
const UNKNOWN = "t9";
const HUMAN = "human:ben";
const AGENT = "agent:codex";
const branchOf = (id: string): string => task(id, null, false).branch;

/** Every call goes through here, so a new input to `derive` changes one line. */
const run = (
  events: ReadonlyArray<Event>,
  commits: ReadonlyArray<GitCommit>,
  plan: Manifest = manifest,
  backfill: Backfill = emptyBackfill,
): Derived => derive(plan, [], config, events, commits, backfill);

const taskOf = (derived: Derived, id: string): DerivedTask =>
  Option.getOrThrow(Array.findFirst(derived.tasks, (derivedTask) => derivedTask.id === id));

const kindsOf = (derived: Derived, id: string): ReadonlyArray<TraceWarningKind> =>
  Array.map(
    Array.filter(derived.warnings, (warning) => warning.taskId === id),
    ({ kind }) => kind,
  );

const line = (taskId: string, status: EventStatus, second: number, actor: Actor = "orchestrator") =>
  Schema.decodeSync(Event)({
    actor,
    status,
    taskId,
    ts: DateTime.formatIso(DateTime.makeUnsafe(second * 1000)),
  });

const shaOf = (n: number): Sha => Schema.decodeSync(Sha)(String.padStart(40, "0")(`${n}`));

/** What git shows of a commit, before it has a sha. */
interface Written {
  readonly branch: string | null;
  readonly file: string;
  readonly onBase: boolean;
  readonly sections: boolean;
  readonly session: boolean;
  readonly taskId: string | null;
}

/** The commit numbered `n`, its trailers complete unless `sections` or `session` says not. */
const commitOf = (written: Written, n: number): GitCommit =>
  Schema.decodeSync(GitCommit)({
    branch: written.branch,
    files: [written.file],
    onBase: written.onBase,
    parents: n === 0 ? [] : [shaOf(n - 1)],
    sections: written.sections ? ["spec.status.derivation"] : [],
    session: written.session ? "s_abc123" : null,
    sha: shaOf(n),
    subject: `Commit ${n}`,
    taskId: written.taskId,
  });

/** A commit with all its trailers, on its task's branch, that the base branch does not reach. */
const committed = (taskId: string, n: number, file: string = PLAIN, onBase = false): GitCommit =>
  commitOf({ branch: branchOf(taskId), file, onBase, sections: true, session: true, taskId }, n);

/** The commit a squash merge leaves on the base branch, with the task's trailers and its file. */
const squashed = (taskId: string, n: number, file: string = PLAIN): GitCommit =>
  commitOf({ branch: null, file, onBase: true, sections: true, session: true, taskId }, n);

const Committed = Schema.Struct({
  branch: Schema.NullOr(Schema.Literals([branchOf("t1"), branchOf("t4"), "cairn-mvp/99-other"])),
  file: Schema.Literals([PLAIN, MIGRATION, INFRA]),
  onBase: Schema.Boolean,
  sections: Schema.Boolean,
  session: Schema.Boolean,
  taskId: Schema.NullOr(Schema.Literals(["t1", "t2", "t3", "t4", UNKNOWN])),
});

const Commits = Schema.Array(Committed).check(Schema.isMaxLength(12));

const commitsOf = (written: ReadonlyArray<Written>): ReadonlyArray<GitCommit> =>
  Array.map(written, commitOf);

const shasOf = (commits: ReadonlyArray<{ readonly sha: Sha }>) =>
  Array.map(commits, ({ sha }) => sha);

/** A task's own commits as the trace lists them: once the base reaches one, only those it reaches. */
const listedOf = <A extends { readonly onBase: boolean }>(
  own: ReadonlyArray<A>,
): ReadonlyArray<A> =>
  Array.some(own, ({ onBase }) => onBase) ? Array.filter(own, ({ onBase }) => onBase) : own;

const Lines = (actor: Schema.Codec<Actor>) =>
  Schema.Array(Schema.Struct({ actor, status: EventStatus })).check(Schema.isMaxLength(12));

/** Lines for `taskId`, one second apart in the order they were written. */
const linesFor = (
  taskId: string,
  lines: ReadonlyArray<{ readonly actor: Actor; readonly status: EventStatus }>,
): ReadonlyArray<Event> =>
  Array.map(lines, ({ actor, status }, second) => line(taskId, status, second, actor));

const Landing = Schema.Literals(["none", "merged", "squashed"]);

/** A task's commits: one that may touch a high-trust path, landed by a merge, a squash or not at all. */
const landedAs = (
  taskId: string,
  landing: typeof Landing.Type,
  file: string,
): ReadonlyArray<GitCommit> =>
  Array.appendAll(
    [committed(taskId, 0, file, landing === "merged")],
    landing === "squashed" ? [squashed(taskId, 1, file)] : [],
  );

it.prop(
  "a task's gate is its plan gate plus each high-trust pattern a commit with its trailer changed",
  [Commits],
  ([written]) => {
    const derived = run([], commitsOf(written));
    // Once the base reaches a task's commits, only those count: the rest are superseded copies.
    const patternsOf = (id: string) =>
      Array.filter(config.humanPaths, (pattern) =>
        Array.some(listedOf(Array.filter(written, ({ taskId }) => taskId === id)), ({ file }) =>
          Option.exists(Record.get(PATTERN_OF, file), (hit) => hit === pattern),
        ),
      );
    expect(Array.map(IDS, (id) => taskOf(derived, id).gate)).toStrictEqual(
      Array.map(IDS, (id) => {
        const reasons = Array.map(patternsOf(id), (pattern) => `path:${pattern}`);
        return { reasons, required: Array.isReadonlyArrayNonEmpty(reasons) };
      }),
    );
  },
);

it.prop(
  "a commit that touches a high-trust path gates the task for every report, as the plan would",
  [Lines(Schema.Literals(["orchestrator", HUMAN, AGENT])), Landing],
  ([lines, landing]) => {
    const events = linesFor("t4", lines);
    const gatedByCommit = run(events, landedAs("t4", landing, MIGRATION));
    const gatedByPlan = run(events, landedAs("t4", landing, PLAIN), manifestWith("t4"));
    expect(taskOf(gatedByCommit, "t4").status).toBe(taskOf(gatedByPlan, "t4").status);
    expect(kindsOf(gatedByCommit, "t4")).toStrictEqual(kindsOf(gatedByPlan, "t4"));
  },
);

it.prop(
  "a landing lands a task whatever its status, and warns only for a gated task no human approved",
  [
    Lines(Schema.Literals(["orchestrator", HUMAN, AGENT])),
    Schema.Literals(["merged", "squashed"]),
    Schema.Boolean,
  ],
  ([lines, landing, gated]) => {
    const plan = manifestWith(gated ? "t4" : null);
    const events = linesFor("t4", lines);
    const unlanded = run(events, landedAs("t4", "none", PLAIN), plan);
    const before = taskOf(unlanded, "t4").status;
    const after = run(events, landedAs("t4", landing, PLAIN), plan);
    expect(taskOf(after, "t4").status).toBe("landed");
    expect(kindsOf(after, "t4")).toStrictEqual(
      Array.appendAll(
        kindsOf(unlanded, "t4"),
        gated && before !== "done" ? ["landed-without-approval"] : [],
      ),
    );
  },
);

it.prop(
  "a task that touched a migration is never done without a human, lands only with a warning, and the tasks above it wait",
  [Lines(Schema.Literals(["orchestrator", AGENT, "agent:claude"])), Landing],
  ([lines, landing]) => {
    const derived = run(linesFor("t1", lines), landedAs("t1", landing, MIGRATION));
    const status = taskOf(derived, "t1").status;
    expect(status).not.toBe("done");
    expect(status === "landed").toBe(
      Array.contains(kindsOf(derived, "t1"), "landed-without-approval"),
    );
    expect(Array.map(["t2", "t3"], (id) => taskOf(derived, id).waiting)).toStrictEqual([
      status === "blocked_on_human",
      status === "blocked_on_human",
    ]);
  },
);

it.prop(
  "each task's commits are the commits with its trailer, oldest first, from the newest-first log git gives",
  [Commits],
  ([written]) => {
    const oldestFirst = commitsOf(written);
    const derived = run([], Array.reverse(oldestFirst));
    expect(Array.map(IDS, (id) => taskOf(derived, id).commits)).toStrictEqual(
      Array.map(IDS, (id) =>
        pipe(
          listedOf(Array.filter(oldestFirst, ({ taskId }) => taskId === id)),
          Array.map(Struct.pick(["files", "parents", "sections", "session", "sha", "subject"])),
        ),
      ),
    );
  },
);

it.prop(
  "a landed task lists only the commits the base reaches, and one the base does not reach lists them all",
  [Schema.Array(Schema.Boolean).check(Schema.isMinLength(1), Schema.isMaxLength(8))],
  ([onBase]) => {
    // Superseded copies of a landed task's commits, still on its old branch, carry its trailer too.
    const oldestFirst = Array.map(onBase, (reached, n) => committed("t4", n, PLAIN, reached));
    const derived = run([], Array.reverse(oldestFirst));
    const landed = Array.some(onBase, (reached) => reached);
    expect(taskOf(derived, "t4").status === "landed").toBe(landed);
    expect(shasOf(taskOf(derived, "t4").commits)).toStrictEqual(
      shasOf(landed ? Array.filter(oldestFirst, (commit) => commit.onBase) : oldestFirst),
    );
  },
);

/** The backfill that names `entries`' tasks for their shas. */
const backfillOf = (entries: ReadonlyArray<readonly [Sha, string]>): Backfill =>
  Schema.decodeUnknownSync(Backfill)({ commits: Record.fromEntries(entries), version: 1 });

/** Commits as `Commits` writes them, each with the task a backfill entry names for it, if any. */
const Backfilled = Schema.Array(
  Schema.Struct({
    backfilled: Schema.NullOr(Schema.Literals(["t1", "t2", "t3", "t4", UNKNOWN])),
    written: Committed,
  }),
).check(Schema.isMaxLength(12));

it.prop(
  "a commit with no task trailer goes to the task the backfill names while the base reaches it, and a trailer still decides",
  [Backfilled],
  ([entries]) => {
    const pairs = Array.map(entries, ({ backfilled, written }, n) => ({
      backfilled,
      commit: commitOf(written, n),
    }));
    const oldestFirst = Array.map(pairs, ({ commit }) => commit);
    const backfill = backfillOf(
      Array.getSomes(
        Array.map(pairs, ({ backfilled, commit }) =>
          Option.map(Option.fromNullOr(backfilled), (id) => [commit.sha, id] as const),
        ),
      ),
    );
    const derived = run([], Array.reverse(oldestFirst), manifest, backfill);
    /** The task a commit goes to: its trailer's, else the backfill's when the base reaches it. */
    const ownerOf = ({ backfilled, commit }: (typeof pairs)[number]): string | null =>
      Predicate.isNotNull(commit.taskId) ? commit.taskId : commit.onBase ? backfilled : null;
    const ownedBy = (id: string) => Array.filter(pairs, (pair) => ownerOf(pair) === id);
    expect(Array.map(IDS, (id) => shasOf(taskOf(derived, id).commits))).toStrictEqual(
      Array.map(IDS, (id) => shasOf(listedOf(Array.map(ownedBy(id), ({ commit }) => commit)))),
    );
    expect(Array.map(IDS, (id) => taskOf(derived, id).status === "landed")).toStrictEqual(
      Array.map(IDS, (id) => Array.some(ownedBy(id), ({ commit }) => commit.onBase)),
    );
    expect(
      Array.map(
        Array.filter(
          derived.warnings,
          ({ kind, message }) => kind === "unknown-task" && String.includes("backfill")(message),
        ),
        ({ sha }) => sha,
      ),
    ).toStrictEqual(
      // The warnings follow the log, newest first.
      Array.reverse(
        Array.map(
          Array.filter(
            pairs,
            ({ backfilled, commit }) =>
              Predicate.isNull(commit.taskId) && commit.onBase && backfilled === UNKNOWN,
          ),
          ({ commit }) => commit.sha,
        ),
      ),
    );
  },
);

/** A commit from before the trailers: no trailer, read from the base branch alone when `onBase`. */
const untrailered = (n: number, onBase: boolean): GitCommit =>
  commitOf({ branch: null, file: PLAIN, onBase, sections: false, session: false, taskId: null }, n);

it.prop(
  "a backfilled commit the base reaches lands its task whatever its status, and one it does not reach lands nothing",
  [Lines(Schema.Literals(["orchestrator", HUMAN, AGENT])), Schema.Boolean],
  ([lines, onBase]) => {
    const older = untrailered(1, onBase);
    const derived = run(linesFor("t4", lines), [older], manifest, backfillOf([[older.sha, "t4"]]));
    expect(taskOf(derived, "t4").status === "landed").toBe(onBase);
    expect(shasOf(taskOf(derived, "t4").commits)).toStrictEqual(onBase ? [older.sha] : []);
  },
);

it("a backfilled commit on the base lands its task, and a trailered commit only on its branch is not listed", () => {
  const older = untrailered(1, true);
  const newer = committed("t1", 2);
  const derived = run([], [newer, older], manifest, backfillOf([[older.sha, "t1"]]));
  expect(taskOf(derived, "t1").status).toBe("landed");
  expect(shasOf(taskOf(derived, "t1").commits)).toStrictEqual([older.sha]);
});

it("a trailer wins over a backfill entry for the same sha", () => {
  const commit = squashed("t4", 0);
  const derived = run([], [commit], manifest, backfillOf([[commit.sha, "t1"]]));
  expect(taskOf(derived, "t4").status).toBe("landed");
  expect(shasOf(taskOf(derived, "t4").commits)).toStrictEqual([commit.sha]);
  expect(taskOf(derived, "t1").status).toBe("pending");
  expect(taskOf(derived, "t1").commits).toStrictEqual([]);
});

/** The plan with `commits` recorded for t1, as a snapshot or a person wrote them. */
const recording = (commits: ReadonlyArray<Sha>) =>
  Schema.decodeUnknownSync(Manifest)({
    baseBranch: "main",
    feature: "cairn-mvp",
    tasks: [
      Struct.assign(task("t1", null, false), { commits }),
      task("t2", "t1", false),
      task("t3", "t2", false),
      task("t4", null, false),
    ],
    version: 1,
  });

it.prop("the commits a manifest records for a task change nothing", [Commits], ([written]) => {
  const newestFirst = Array.reverse(commitsOf(written));
  expect(run([], newestFirst, recording(shasOf(newestFirst)))).toStrictEqual(run([], newestFirst));
});

/** The manifest task whose branch it is, or null for any other branch. */
const ownerOf = (branch: string): string | null =>
  Option.getOrNull(Array.findFirst(IDS, (id) => branchOf(id) === branch));

/** The part of a warning the commit warnings are checked on. */
interface Flagged {
  readonly kind: TraceWarningKind;
  readonly sha: string;
  readonly taskId: string | null;
}

it.prop(
  "a commit on a task branch without its trailers, or with a trailer for an unknown task, is a warning",
  [Commits],
  ([written]) => {
    const commits = Array.map(written, (fields, n) =>
      commitOf(Struct.assign(fields, { onBase: false }), n),
    );
    const expected = Array.flatMap(commits, (commit): ReadonlyArray<Flagged> => {
      const incomplete =
        Predicate.isNull(commit.taskId) || !Array.isReadonlyArrayNonEmpty(commit.sections);
      return Array.flatten([
        pipe(
          Option.fromNullOr(commit.branch),
          Option.filter(() => incomplete),
          Option.map((branch): Flagged => ({
            kind: "missing-trailers",
            sha: commit.sha,
            taskId: ownerOf(branch),
          })),
          Option.toArray,
        ),
        commit.taskId === UNKNOWN
          ? [{ kind: "unknown-task" as const, sha: commit.sha, taskId: commit.taskId }]
          : [],
      ]);
    });
    expect(
      Array.map(run([], commits).warnings, (warning) =>
        Struct.pick(warning, ["kind", "sha", "taskId"]),
      ),
    ).toStrictEqual(expected);
  },
);

const isSessionWarning = ({ kind, message }: { kind: string; message: string }) =>
  kind === "missing-trailers" && String.includes("Cairn-Session")(message);

it.prop(
  "a Cairn-Session trailer that is not a session id is a missing-trailers warning, and an absent one is none",
  [
    Schema.Array(Schema.Struct({ malformed: Schema.Boolean, written: Committed })).check(
      Schema.isMaxLength(12),
    ),
  ],
  ([entries]) => {
    const pairs = Array.map(entries, ({ malformed, written }, n) => {
      const commit = commitOf(
        Struct.assign(written, { session: written.session && !malformed }),
        n,
      );
      return {
        bare: commit,
        commit: malformed ? Struct.assign(commit, { malformedSession: "s_typo" }) : commit,
        malformed,
      };
    });
    const newestFirst = Array.reverse(pairs);
    const derived = run(
      [],
      Array.map(newestFirst, ({ commit }) => commit),
    );
    expect(
      Array.map(Array.filter(derived.warnings, isSessionWarning), (warning) =>
        Struct.pick(warning, ["kind", "sha", "taskId"]),
      ),
    ).toStrictEqual(
      Array.map(
        Array.filter(newestFirst, ({ malformed }) => malformed),
        ({ commit }): Flagged => ({
          kind: "missing-trailers",
          sha: commit.sha,
          taskId: Predicate.isNotNull(commit.taskId)
            ? commit.taskId
            : Option.getOrNull(Option.flatMapNullishOr(Option.fromNullOr(commit.branch), ownerOf)),
        }),
      ),
    );
    // Without the malformed value the session is absent, and the other warnings stay the same.
    expect(Array.filter(derived.warnings, Predicate.not(isSessionWarning))).toStrictEqual(
      run(
        [],
        Array.map(newestFirst, ({ bare }) => bare),
      ).warnings,
    );
  },
);

const finished = [line("t4", "running", 1), line("t4", "done", 2)];

it("a squash merge on the base branch lands a done task", () => {
  const derived = run(finished, [committed("t4", 0), squashed("t4", 1)]);
  expect(taskOf(derived, "t4").status).toBe("landed");
  expect(derived.warnings).toStrictEqual([]);
});

it("a commit the base reaches lands a running task with its attempt still open, and a gated one no human approved warns", () => {
  const derived = run(
    [line("t4", "running", 1), line("t1", "running", 1)],
    [committed("t4", 0, PLAIN, true), committed("t1", 1, PLAIN, true)],
    manifestWith("t1"),
  );
  expect(Array.map(["t4", "t1"], (id) => taskOf(derived, id).status)).toStrictEqual([
    "landed",
    "landed",
  ]);
  expect(Array.map(taskOf(derived, "t4").attempts, ({ outcome }) => outcome)).toStrictEqual([
    "open",
  ]);
  expect(derived.warnings).toStrictEqual([
    {
      kind: "landed-without-approval",
      message: `t1: ${String.slice(0, 7)(shaOf(1))} reached the base branch while the task was running, with no human approval; it landed`,
      sha: shaOf(1),
      taskId: "t1",
    },
  ]);
});

it("a task whose own commits the base branch reaches lands", () => {
  expect(taskOf(run(finished, [committed("t4", 0, PLAIN, true)]), "t4").status).toBe("landed");
  expect(taskOf(run(finished, [committed("t4", 0)]), "t4").status).toBe("done");
});

it("a migration committed after done holds the task for a human, and landing first is a warning", () => {
  const held = run(finished, [committed("t4", 0, MIGRATION)]);
  expect(taskOf(held, "t4").status).toBe("blocked_on_human");
  expect(taskOf(held, "t4").gate).toStrictEqual({
    reasons: ["path:**/migrations/**"],
    required: true,
  });
  expect(held.warnings).toStrictEqual([]);
  const derived = run(finished, [committed("t4", 0, MIGRATION, true)]);
  expect(taskOf(derived, "t4").status).toBe("landed");
  expect(derived.warnings).toStrictEqual([
    {
      kind: "landed-without-approval",
      message: `t4: ${String.slice(0, 7)(shaOf(0))} reached the base branch while the task was blocked_on_human, with no human approval; it landed`,
      sha: shaOf(0),
      taskId: "t4",
    },
  ]);
  const approved = run(Array.append(finished, line("t4", "done", 3, HUMAN)), [
    committed("t4", 0, MIGRATION, true),
  ]);
  expect(taskOf(approved, "t4").status).toBe("landed");
  expect(approved.warnings).toStrictEqual([]);
});

it("a commit only on the base branch needs no trailers", () => {
  const plain = commitOf(
    { branch: null, file: PLAIN, onBase: true, sections: false, session: false, taskId: null },
    0,
  );
  expect(run([], [plain]).warnings).toStrictEqual([]);
});
