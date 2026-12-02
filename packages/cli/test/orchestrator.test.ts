import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { SessionId, TraceJson } from "@prddd/contract";
import type { ManifestTask, TaskId, Trace } from "@prddd/contract";
import {
  appendEvent,
  cairnDir,
  formatTrailers,
  parseEvent,
  parseManifest,
} from "@prddd/contract/js";
import {
  Array,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Record,
  Ref,
  Result,
  Schema,
  Stream,
  String,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { fileURLToPath } from "node:url";

import { MainCheckout } from "../src/main-checkout.ts";
import { TraceStore } from "../src/trace-store.ts";

/**
 * The orchestrator contract of `spec.orchestrator-adapter`, played by a scripted orchestrator. It
 * reads and writes the workspace with `@prddd/contract/js` and runs the real `prd` CLI as a child
 * process; the stack work Graphite does is done with plain git: `gt checkout` is a detached
 * checkout, `gt create` and `gt modify --commit` a branch and a commit, and a squash merge onto
 * `main` is what `gt sync` finds when a pull request lands.
 */
/** The first event's time; the clock then ticks a minute at a time. */
const EPOCH = DateTime.makeUnsafe("2026-01-01T00:00:00Z");

/** In the main checkout's `.env`, so `prd session put` has to redact it from a log sent from any worktree. */
const SECRET = "long-local-secret-value";

const CLI = fileURLToPath(new URL("../src/main.ts", import.meta.url));

const PRD = "# Product {#prd.product}\n\n## Store {#prd.store}\n";
const SPEC = "# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: `prd.store`\n";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const decodeTrace = Schema.decodeUnknownEffect(TraceJson);

interface Plan {
  readonly id: string;
  readonly parent: string | null;
  readonly dependsOn: ReadonlyArray<string>;
  readonly worktree: string;
  readonly gated: boolean;
}

const planned = (
  id: string,
  worktree: string,
  options: Partial<Pick<Plan, "parent" | "dependsOn" | "gated">> = {},
): Plan => ({ dependsOn: [], gated: false, parent: null, ...options, id, worktree });

const taskOf = (plan: Plan, at: number) => ({
  branch: `store/0${at}-task-${plan.id}`,
  commits: [],
  dependsOn: plan.parent === null ? plan.dependsOn : Array.append(plan.dependsOn, plan.parent),
  files: [`${plan.id}.txt`],
  humanGate: { reasons: plan.gated ? ["tag:human"] : [], required: plan.gated },
  id: plan.id,
  model: "sonnet",
  parent: plan.parent,
  prdSections: ["prd.store"],
  reasoning: "high",
  sessions: [],
  specSections: ["spec.store"],
  status: "pending",
  title: `Title of ${plan.id}`,
  worktree: plan.worktree,
});

/**
 * Chain a is t1, then t2 (gated), then t3, all in worktree a. t4 is alone in b, t5 needs t4 from
 * another stack, t6 will fail and t7 stands on it.
 */
const BIG: ReadonlyArray<Plan> = [
  planned("t1", "a"),
  planned("t2", "a", { gated: true, parent: "t1" }),
  planned("t3", "a", { parent: "t2" }),
  planned("t4", "b"),
  planned("t5", "c", { dependsOn: ["t4"] }),
  planned("t6", "f"),
  planned("t7", "f", { parent: "t6" }),
];

/** A gated t1 with t2 on it. */
const SMALL: ReadonlyArray<Plan> = [
  planned("t1", "a", { gated: true }),
  planned("t2", "a", { parent: "t1" }),
];

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

/** Runs a program and gives its exit code and output. `stdin` is written to it when there is some. */
const run = (cwd: string, command: string, args: ReadonlyArray<string>, stdin?: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(
        ChildProcess.make(command, args, {
          cwd,
          stdin: stdin === undefined ? "ignore" : Stream.encodeText(Stream.make(stdin)),
        }),
      );
      const [out, err, code] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(child.stdout)),
          Stream.mkString(Stream.decodeText(child.stderr)),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { code, err, out } satisfies Run;
    }),
  );

/** A command the test wrote, so a non-zero exit is a defect. */
const must = (cwd: string, command: string, args: ReadonlyArray<string>, stdin?: string) =>
  Effect.filterOrElse(
    run(cwd, command, args, stdin),
    (ran) => ran.code === 0,
    (ran) =>
      Effect.die(`${command} ${Array.join(args, " ")} exited ${ran.code}: ${ran.err}${ran.out}`),
  );

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.map(must(cwd, "git", args), ({ out }) => String.trim(out));

const prd = (cwd: string, args: ReadonlyArray<string>, stdin?: string) =>
  must(cwd, process.execPath, Array.prepend(args, CLI), stdin);

const harness = (plans: ReadonlyArray<Plan>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const base = yield* fs.makeTempDirectoryScoped();
    const root = path.join(base, "repo");
    yield* git(base, ["init", "-qb", "main", root]);
    yield* git(root, ["config", "user.name", "Orchestrator"]);
    yield* git(root, ["config", "user.email", "orchestrator@example.test"]);
    yield* git(root, ["config", "commit.gpgsign", "false"]);
    yield* fs.writeFileString(path.join(root, ".env"), `TOKEN=${SECRET}\n`);
    yield* git(root, ["commit", "--allow-empty", "-qm", "Initial commit"]);
    const cairn = path.join(root, ".cairn");
    yield* fs.makeDirectory(cairn);
    yield* fs.writeFileString(path.join(cairn, "prd.md"), PRD);
    yield* fs.writeFileString(path.join(cairn, "spec.md"), SPEC);
    yield* fs.writeFileString(
      path.join(cairn, "manifest.json"),
      encodeJson({
        baseBranch: "main",
        feature: "store",
        tasks: Array.map(plans, taskOf),
        version: 1,
      }),
    );
    const clock = yield* Ref.make(0);
    /** A timestamp a minute after the last, so events sort in the order they were written. */
    const stamp = Effect.map(
      Ref.updateAndGet(clock, (n) => n + 1),
      (n) => DateTime.formatIso(DateTime.add(EPOCH, { minutes: n })),
    );

    /** `prd status --json`, which is also how the orchestrator learns every status. */
    const trace: Effect.Effect<Trace, unknown, ChildProcessSpawner.ChildProcessSpawner> =
      Effect.flatMap(prd(root, ["status", "--json"]), ({ out }) => decodeTrace(out));
    const manifestOf = Effect.flatMap(
      fs.readFileString(path.join(cairn, "manifest.json")),
      (text) => Effect.sync(() => parseManifest(decodeJson(text))),
    );
    /**
     * Step 1: the manifest through `parseManifest` and the statuses from `prd status --json`.
     * `ready` is every pending task whose dependencies on its own chain are `done` or `landed`
     * and whose other dependencies have `landed`.
     */
    const look = Effect.gen(function* () {
      const manifest = yield* manifestOf;
      const found = yield* trace;
      const status = Record.fromIterableWith(
        found.tasks,
        (task) => [task.id, task.status] as const,
      );
      const byId = Record.fromIterableBy(manifest.tasks, (task) => task.id);
      const chainOf = (task: ManifestTask): ReadonlyArray<TaskId> =>
        Array.unfold(task.parent, (id) =>
          Option.flatMap(Option.fromNullishOr(id), (up) =>
            Option.map(Record.get(byId, up), (above) => [up, above.parent] as const),
          ),
        );
      const is = (id: TaskId, accepted: ReadonlyArray<string>) =>
        Option.exists(Record.get(status, id), (current) => Array.contains(accepted, current));
      return {
        ready: Array.filter(
          manifest.tasks,
          (task) =>
            is(task.id, ["pending"]) &&
            Array.every(task.dependsOn, (need) =>
              is(need, Array.contains(chainOf(task), need) ? ["done", "landed"] : ["landed"]),
            ),
        ),
        statuses: Array.map(found.tasks, (task) => `${task.id} ${task.status}`),
        trace: found,
      };
    });

    const checkoutOf = (task: ManifestTask) => path.join(base, `repo-${task.worktree}`);
    const eventsOf = (cwd: string) => path.join(cairnDir(cwd), "events.jsonl");
    const report = (task: ManifestTask, cwd: string, status: string) =>
      Effect.flatMap(stamp, (ts) =>
        Effect.sync(() =>
          appendEvent(eventsOf(cwd), {
            status,
            taskId: task.id,
            ts,
          }),
        ),
      );

    /** Steps 2 and 3: the task's worktree, started from its parent or `main`, then `running`. */
    const begin = Effect.fn("begin")(function* (task: ManifestTask) {
      const cwd = checkoutOf(task);
      if (!(yield* fs.exists(cwd))) yield* git(root, ["worktree", "add", "--detach", cwd, "main"]);
      const manifest = yield* manifestOf;
      const from = Option.match(
        Option.flatMap(Option.fromNullishOr(task.parent), (id) =>
          Array.findFirst(manifest.tasks, (candidate) => candidate.id === id),
        ),
        { onNone: () => "main", onSome: (parent) => parent.branch },
      );
      yield* git(cwd, ["checkout", "--detach", from]);
      yield* report(task, cwd, "running");
      return cwd;
    });

    /**
     * Steps 4 to 6: the agent commits its work with the trailers, the log goes to `prd session put`,
     * and the orchestrator reports how it ended.
     */
    const finish = Effect.fn("finish")(function* (
      task: ManifestTask,
      cwd: string,
      options: {
        readonly agent?: "failed";
        readonly reportAs?: string;
        readonly putSession?: boolean;
      } = {},
    ) {
      const session = SessionId.make(`s_${task.id}run001`);
      if (options.agent !== "failed") {
        yield* git(cwd, ["checkout", "-b", task.branch]);
        yield* fs.writeFileString(path.join(cwd, `${task.id}.txt`), `${task.id}\n`);
        yield* git(cwd, ["add", "-A"]);
        yield* git(cwd, [
          "commit",
          "-qm",
          task.title,
          "-m",
          formatTrailers({ sections: task.specSections, sessionId: session, taskId: task.id }),
        ]);
      }
      if (options.putSession !== false)
        yield* prd(
          cwd,
          ["session", "put", "--task", task.id, "--id", session],
          `${encodeJson({ note: SECRET, task: task.id, tool: "edit" })}\n`,
        );
      yield* report(
        task,
        cwd,
        options.agent === "failed"
          ? "failed"
          : (options.reportAs ?? (task.humanGate.required ? "blocked_on_human" : "done")),
      );
    });

    /** What `gt sync` finds once a pull request has been squash merged. */
    const squash = Effect.fn("squash")(function* (task: ManifestTask) {
      yield* git(root, ["merge", "--squash", task.branch]);
      yield* git(root, [
        "commit",
        "-qm",
        task.title,
        "-m",
        formatTrailers({
          sections: task.specSections,
          sessionId: SessionId.make(`s_${task.id}run001`),
          taskId: task.id,
        }),
      ]);
      return yield* git(root, ["rev-parse", "HEAD"]);
    });

    /** The status events in `events.jsonl`, each a line `parseEvent` accepts. */
    const events = Effect.map(fs.readFileString(path.join(cairn, "events.jsonl")), (text) =>
      Array.filterMap(Array.filter(String.split(text, "\n"), String.isNonEmpty), (line) => {
        const event = parseEvent(line);
        return event.kind === "usage" ? Result.failVoid : Result.succeed(event);
      }),
    );

    /** Fails unless the `parent` commit or branch is an ancestor of `child`'s branch, as a checkout of it first makes it. */
    const descends = (child: ManifestTask, parent: string) =>
      git(root, ["merge-base", "--is-ancestor", parent, child.branch]);

    return { begin, descends, events, finish, look, root, squash };
  });

const ids = (tasks: ReadonlyArray<ManifestTask>) => Array.map(tasks, (task) => task.id);

const taskIn = (trace: Trace, id: string) =>
  Array.findFirst(trace.tasks, (task) => task.id === id).pipe(Option.getOrThrow);

const taskNamed = (tasks: ReadonlyArray<ManifestTask>, id: string) =>
  Array.findFirst(tasks, (task) => task.id === id).pipe(Option.getOrThrow);

it.live(
  "an orchestrator following the contract builds a stack, waits at the gate and sees each landing",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* harness(BIG);

      // Step 1: the tasks that can start are pending with no dependency unmet, in different worktrees.
      const first = (yield* orchestrator.look).ready;
      expect(ids(first)).toEqual(["t1", "t4", "t6"]);
      expect(Array.dedupe(Array.map(first, (task) => task.worktree))).toHaveLength(3);

      // Steps 2 and 3: each gets a worktree and a `running` event, written from that worktree.
      const checkouts = yield* Effect.forEach(first, orchestrator.begin);
      const started = yield* orchestrator.look;
      expect(started.statuses).toEqual([
        "t1 running",
        "t2 pending",
        "t3 pending",
        "t4 running",
        "t5 pending",
        "t6 running",
        "t7 pending",
      ]);
      expect(ids(started.ready)).toEqual([]);

      // Steps 4 to 6: a commit with trailers, the session, then `done` or `failed`.
      yield* Effect.forEach(Array.zip(first, checkouts), ([task, cwd]) =>
        orchestrator.finish(task, cwd, task.id === "t6" ? { agent: "failed" } : {}),
      );
      const finished = yield* orchestrator.look;
      expect(finished.statuses).toEqual([
        "t1 done",
        "t2 pending",
        "t3 pending",
        "t4 done",
        "t5 pending",
        "t6 failed",
        "t7 pending",
      ]);
      expect(finished.trace.warnings).toEqual([]);
      expect(
        Array.map(taskIn(finished.trace, "t1").commits, (commit) => [
          commit.session,
          commit.sections,
        ]),
      ).toEqual([["s_t1run001", ["spec.store"]]]);
      // t5 needs t4 from another stack, which has not landed, and t7 stands on a failed task.
      expect(ids(finished.ready)).toEqual(["t2"]);

      // A gated task stops its chain: the orchestrator reports `blocked_on_human`.
      const gate = taskNamed(finished.ready, "t2");
      const gateCheckout = yield* orchestrator.begin(gate);
      yield* orchestrator.finish(gate, gateCheckout);
      const blocked = yield* orchestrator.look;
      expect(blocked.statuses).toContain("t2 blocked_on_human");
      expect(taskIn(blocked.trace, "t3").waiting).toBe(true);
      expect(taskIn(blocked.trace, "t3").canStart).toBe(false);
      expect(ids(blocked.ready)).toEqual([]);

      // Only `prd approve` frees it.
      expect((yield* prd(orchestrator.root, ["approve", "t2"])).out).toContain("t2 done");
      const approved = yield* orchestrator.look;
      expect(ids(approved.ready)).toEqual(["t3"]);
      expect(taskIn(approved.trace, "t3").canStart).toBe(true);

      // A squash merge onto main carries the trailers, so git alone lands t4, and t5 can start.
      const mainTip = yield* orchestrator.squash(taskNamed(first, "t4"));
      const landed = yield* orchestrator.look;
      expect(ids(landed.ready)).toEqual(["t3", "t5"]);
      yield* Effect.forEach(landed.ready, (task) =>
        Effect.flatMap(orchestrator.begin(task), (cwd) => orchestrator.finish(task, cwd)),
      );
      // t5 started from the squash commit that landed t4, the new tip of main.
      yield* orchestrator.descends(taskNamed(landed.ready, "t5"), mainTip);
      yield* orchestrator.descends(gate, taskNamed(first, "t1").branch);
      yield* orchestrator.descends(taskNamed(landed.ready, "t3"), gate.branch);
      const end = yield* orchestrator.look;
      expect(end.statuses).toEqual([
        "t1 done",
        "t2 done",
        "t3 done",
        "t4 landed",
        "t5 done",
        "t6 failed",
        "t7 pending",
      ]);
      expect(end.trace.warnings).toEqual([]);

      // Every event the orchestrator and `prd approve` appended is a line the contract parses.
      const events = yield* orchestrator.events;
      expect(
        Array.map(
          Array.filter(events, (event) => event.taskId === "t2"),
          (event) => [event.status, event.actor],
        ),
      ).toEqual([
        ["running", "orchestrator"],
        ["blocked_on_human", "orchestrator"],
        ["done", "human:Orchestrator"],
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  120_000,
);

it.live(
  "a gated task reported done stays blocked, and the session and trailers of its commit are checked",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* harness(SMALL);
      const gate = taskNamed((yield* orchestrator.look).ready, "t1");
      const cwd = yield* orchestrator.begin(gate);
      yield* orchestrator.finish(gate, cwd, { reportAs: "done" });

      // The machine enforces the gate, not the orchestrator, so its child does not start.
      const reported = yield* orchestrator.look;
      expect(reported.statuses).toEqual(["t1 blocked_on_human", "t2 pending"]);
      expect(ids(reported.ready)).toEqual([]);
      expect(reported.trace.warnings).toEqual([]);

      // The trailer's session ID resolves to the redacted log `prd session put` stored.
      const reportedSession = Array.head(taskIn(reported.trace, "t1").commits).pipe(
        Option.flatMap((commit) => Option.fromNullishOr(commit.session)),
        Option.getOrThrow,
      );
      const stored = yield* TraceStore.use((store) => store.get(reportedSession)).pipe(
        Effect.provide(Layer.provide(TraceStore.layer, MainCheckout.fixed(orchestrator.root))),
      );
      expect([stored.taskId, stored.log]).toEqual([
        "t1",
        `${encodeJson({ note: "[REDACTED:env]", task: "t1", tool: "edit" })}\n`,
      ]);

      // A commit on the task's branch without trailers is a warning, not a landing.
      yield* git(cwd, ["commit", "--allow-empty", "-qm", "A change with no trailers"]);
      const warned = yield* orchestrator.look;
      expect(Array.map(warned.trace.warnings, (warning) => warning.kind)).toEqual([
        "missing-trailers",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
);
