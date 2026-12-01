import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  type ContinueInput,
  Manifest,
  PrdSectionId,
  TaskDraft,
  type PlanInput,
  type PlanResult,
} from "@prddd/contract";
import {
  Array,
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schema,
  Struct,
} from "effect";
import { SqlClient } from "effect/sql";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { sqliteClient } from "../src/trace-store.ts";
import { Git } from "../src/git.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { Planner, PlannerError } from "../src/planner.ts";
import { runOperation } from "../src/operations/run.ts";
import {
  livePlanContinueOperation,
  planAcceptOperation,
  planContinueOperation,
  planOperation,
} from "../src/operations/plan.ts";
import { planLoop } from "../src/commands/plan-cli.ts";
import { DRAFT_QUESTION, WRITE_QUESTION } from "../src/commands/plan.ts";
import { TestClock, TestConsole } from "effect/testing";
import { stubPlanner } from "./fixtures/stub-planner.ts";
import { scriptedTerminal } from "./fixtures/scripted-terminal.ts";
import { reportedError, terminalContinue } from "./fixtures/plan-terminal.ts";

const input: PlanInput = {
  part: [],
  source: null,
  model: null,
  provider: null,
  respec: false,
  stopAfter: null,
  dryRun: false,
};
const prd =
  "# Notes {#prd.notes}\n\n## Capture {#prd.capture}\n\nKeep a note.\n\nDone when:\n\n- Draft: Reloading keeps the note. {#prd.capture#v1}\n";
const spec =
  "# Spec\n\n## Capture {#spec.capture}\n\n- Implements: `prd.capture`\n- Files: `src/capture.ts`\n\nKeep a note.\n";
const draftFor = (specSection: string) =>
  Schema.decodeSync(TaskDraft)({
    category: "feature",
    dependsOn: [],
    files: ["src/capture.ts"],
    model: "sonnet",
    prdSections: ["prd.capture"],
    reasoning: "high",
    specSections: [specSection],
    title: "Keep a note",
  });
const draft = draftFor("spec.capture");
const requireDecision = (result: PlanResult) => {
  if (result.kind !== "needs-decision") throw new Error(`Expected decision, got ${result.kind}`);
  return result;
};
const sharing =
  "### Sharing {#spec.capture.sharing}\n\n- Under: `spec.capture`\n- Implements: `prd.share`\n- Files: `src/share.ts`\n\nShare a note.\n";
const fixtureWith = Effect.fn("planDecisionsTest.fixture")(function* (
  drafted: TaskDraft,
  specReply: (
    at: (name: string) => string,
  ) => Effect.Effect<string, PlannerError, FileSystem.FileSystem> = () => Effect.succeed(spec),
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const at = (name: string) => path.join(root, ".cairn", name);
  yield* fs.makeDirectory(path.join(root, ".cairn"));
  yield* fs.writeFileString(at("prd.md"), prd);
  yield* fs.writeFileString(at("events.jsonl"), "");
  const taskCalls = yield* Ref.make(0);
  const services = Layer.mergeAll(
    MainCheckout.fixed(root),
    Git.memory(),
    Layer.succeed(
      Planner,
      stubPlanner({
        spec: () => specReply(at).pipe(Effect.provideService(FileSystem.FileSystem, fs)),
        sections: () => Effect.succeed(sharing),
        tasks: () => Ref.update(taskCalls, (n) => n + 1).pipe(Effect.as([drafted])),
      }),
    ),
  );
  const startWith = (given: PlanInput) =>
    runOperation(planOperation, given).pipe(Effect.provide(services));
  const start = startWith(input);
  const next = (id: string, answer: string | null, answers: Record<string, string> = {}) =>
    runOperation(planContinueOperation, { decision: id, answer, answers }).pipe(
      Effect.provide(services),
    );
  const nextLive = (id: string, answer: string | null, answers: Record<string, string> = {}) =>
    runOperation(livePlanContinueOperation, { decision: id, answer, answers }).pipe(
      Effect.provide(services),
    );
  /** `prd plan --continue <id> --answer <answer>` typed at a terminal. */
  const continueAtTerminal = (id: string, answer: "yes" | "no") =>
    terminalContinue(id, answer).pipe(Effect.provide(Layer.merge(services, scriptedTerminal([]))));
  /** The interactive `prd plan` answering `answers`, whose process stops at its first "no" continuation. */
  const stoppingAtNo = (
    answers: ReadonlyArray<string>,
    shown: (question: string) => Effect.Effect<void> = () => Effect.void,
  ) =>
    planLoop({
      plan: planOperation,
      continue: Struct.assign(planContinueOperation, {
        run: (given: ContinueInput) =>
          given.answer === "no" ? Effect.interrupt : planContinueOperation.run(given),
      }),
      accept: planAcceptOperation,
    })(
      { respec: false, spec: false, yes: false },
      { json: false, decision: undefined, answer: undefined, answers: undefined },
    ).pipe(Effect.provide(Layer.merge(services, scriptedTerminal(answers, shown))));
  return {
    fs,
    at,
    start,
    startWith,
    next,
    nextLive,
    continueAtTerminal,
    stoppingAtNo,
    taskCalls,
  };
});
const fixture = fixtureWith(draft);
/** The writes a decision stored for its approval. */
const storedWrites = (database: string, decision: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      payload: string;
    }>`select payload from plan_decisions where id=${decision}`;
    const envelope = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Struct({ payload: Schema.String })),
    )(row?.payload);
    const { state } = yield* Schema.decodeEffect(
      Schema.fromJsonString(
        Schema.Struct({
          state: Schema.Struct({
            writes: Schema.Array(Schema.Struct({ file: Schema.String, text: Schema.String })),
          }),
        }),
      ),
    )(envelope.payload);
    return state.writes;
  }).pipe(Effect.provide(sqliteClient(database)));

it.effect("plans through statements, spec and tasks once without changing approval events", () =>
  Effect.gen(function* () {
    const { fs, at, start, next, taskCalls } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    expect(statements.checkpoint).toBe("statements");
    const reviewed = yield* Effect.map(
      next(statements.decision, null, { "prd.capture#v1": "accept" }),
      requireDecision,
    );
    expect(reviewed.checkpoint).toBe("spec");
    const offered = yield* Effect.map(next(reviewed.decision, "yes"), requireDecision);
    expect(offered.checkpoint).toBe("tasks");
    const hasManifest = yield* fs.exists(at("manifest.json"));
    expect(hasManifest).toBe(false);
    const saved = yield* next(offered.decision, "yes");
    expect(saved.kind).toBe("done");
    const count = yield* Ref.get(taskCalls);
    expect(count).toBe(1);
    // The manifest is the one reviewed: the decision's stored write, holding the reviewed new tasks.
    const manifest = yield* fs.readFileString(at("manifest.json"));
    const stored = yield* storedWrites(at("cairn.db"), offered.decision);
    expect(Array.findFirst(stored, ({ file }) => file === "manifest.json")).toEqual(
      Option.some({ file: "manifest.json", text: manifest }),
    );
    const written = yield* Schema.decodeEffect(Schema.fromJsonString(Manifest))(manifest);
    expect(Array.map(written.tasks, ({ id }) => id)).toEqual(
      offered.review.checkpoint === "tasks" ? offered.review.new : [],
    );
    expect(written.tasks).toMatchObject([
      { title: "Keep a note", model: "sonnet", reasoning: "high", specSections: ["spec.capture"] },
    ]);
    const events = yield* fs.readFileString(at("events.jsonl"));
    expect(events).toBe("");
    const used = yield* Effect.flip(next(offered.decision, "yes"));
    expect(used.code).toBe("decision-used");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("identifies stale reviewed files before invoking the planner or writing a manifest", () =>
  Effect.gen(function* () {
    const { fs, at, start, next, taskCalls } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const reviewed = yield* Effect.map(next(statements.decision, null, {}), requireDecision);
    yield* fs.writeFileString(at("spec.md"), "edited by the reviewer\n");
    const refused = yield* Effect.flip(next(reviewed.decision, "yes"));
    expect(refused.code).toBe("stale-decision");
    expect(refused.message).toContain(".cairn/spec.md");
    expect(refused.changed).toEqual([]);
    const count = yield* Ref.get(taskCalls);
    expect(count).toBe(0);
    const hasManifest = yield* fs.exists(at("manifest.json"));
    expect(hasManifest).toBe(false);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("retries the same accepted task decision after an interrupted file sequence", () =>
  Effect.gen(function* () {
    const { fs, at, start, next, taskCalls } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const reviewed = yield* Effect.map(next(statements.decision, null, {}), requireDecision);
    const offered = yield* Effect.map(next(reviewed.decision, "yes"), requireDecision);
    const stopped = yield* Effect.flip(
      next(offered.decision, "yes").pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          rename: (from, to) =>
            to === at("spec.md") ? Effect.die("simulated interrupted save") : fs.rename(from, to),
        }),
      ),
    );
    expect(stopped.changed).toContain(".cairn/manifest.json");
    const resumed = yield* next(offered.decision, "yes");
    expect(resumed.kind).toBe("done");
    const count = yield* Ref.get(taskCalls);
    expect(count).toBe(1);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "declines a review, rejects an unknown decision and leaves manifest and events untouched",
  () =>
    Effect.gen(function* () {
      const { fs, at, start, next, taskCalls } = yield* fixture;
      const unknown = yield* Effect.flip(next("d_missingdecision", "yes"));
      expect(unknown.code).toBe("unknown-decision");
      const statements = yield* Effect.map(start, requireDecision);
      const invalid = yield* Effect.flip(next(statements.decision, "yes"));
      expect(invalid.code).toBe("invalid-input");
      const reviewed = yield* Effect.map(next(statements.decision, null, {}), requireDecision);
      const no = yield* next(reviewed.decision, "no");
      expect(no.kind).toBe("stopped");
      const hasManifest = yield* fs.exists(at("manifest.json"));
      const count = yield* Ref.get(taskCalls);
      expect([hasManifest, count]).toEqual([false, 0]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("competing task decisions cannot interleave their reviewed files", () =>
  Effect.gen(function* () {
    const { fs, at, start, next } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const specReview = yield* Effect.map(next(statements.decision, null), requireDecision);
    const first = yield* Effect.map(next(specReview.decision, "yes"), requireDecision);
    const second = "d_competingreview";
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into plan_decisions(id,checkpoint,revision,payload,created_at) select ${second},checkpoint,revision,payload,created_at from plan_decisions where id=${first.decision}`;
    }).pipe(Effect.provide(sqliteClient(at("cairn.db"))));
    const writing = yield* Deferred.make<void>();
    const proceed = yield* Deferred.make<void>();
    const worker = yield* next(first.decision, "yes").pipe(
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        readFile: (file) =>
          (file === at("prd.md")
            ? Deferred.succeed(writing, undefined).pipe(Effect.andThen(Deferred.await(proceed)))
            : Effect.void
          ).pipe(Effect.andThen(fs.readFile(file))),
      }),
      Effect.forkChild,
    );
    yield* Deferred.await(writing);
    const busy = yield* Effect.flip(next(second, "yes"));
    expect(busy).toMatchObject({ code: "decision-busy", changed: [] });
    yield* Deferred.succeed(proceed, undefined);
    yield* Fiber.join(worker);
    const stale = yield* Effect.flip(next(second, "yes"));
    expect(stale.code).toBe("stale-decision");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a refused plan fails with the refusal's own code and hint", () =>
  Effect.gen(function* () {
    const { fs, at, start, startWith, next } = yield* fixtureWith(draftFor("spec.missing"));
    const statements = yield* Effect.map(start, requireDecision);
    const reviewed = yield* Effect.map(next(statements.decision, null, {}), requireDecision);
    const lint = yield* Effect.flip(next(reviewed.decision, "yes"));
    expect(lint).toMatchObject({
      code: "manifest-refused",
      message: "manifest.json was not written: lint found 1 error",
      hint: "Fix what lint found in the spec, then plan again.",
    });
    const hasManifest = yield* fs.exists(at("manifest.json"));
    expect(hasManifest).toBe(false);
    const part = yield* Effect.flip(
      startWith({ ...input, part: [Schema.decodeSync(PrdSectionId)("prd.missing")] }),
    );
    expect(part).toMatchObject({ code: "part-refused", hint: "Name a PRD heading or list item." });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("--respec on a started stack fails with respec-refused", () =>
  Effect.gen(function* () {
    const { fs, at, start, startWith, next } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const reviewed = yield* Effect.map(next(statements.decision, null, {}), requireDecision);
    const offered = yield* Effect.map(next(reviewed.decision, "yes"), requireDecision);
    yield* next(offered.decision, "yes");
    // t1 starts: its derived status leaves pending. The manifest stores none.
    yield* fs.writeFileString(
      at("events.jsonl"),
      '{"ts":"2026-11-30T00:00:00.000Z","taskId":"t1","status":"running"}\n',
    );
    const refused = yield* Effect.flip(startWith({ ...input, respec: true }));
    expect(refused).toMatchObject({
      code: "respec-refused",
      message: expect.stringContaining("t1"),
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a spec review lists the sections this run will draft tasks for, and no other", () =>
  Effect.gen(function* () {
    const { fs, at, start, next } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const reviewed = yield* Effect.map(
      next(statements.decision, null, { "prd.capture#v1": "accept" }),
      requireDecision,
    );
    // A fresh spec is reviewed whole.
    expect(reviewed.review).toMatchObject({
      checkpoint: "spec",
      sections: [{ id: "spec.spec" }, { id: "spec.capture" }],
    });
    const offered = yield* Effect.map(next(reviewed.decision, "yes"), requireDecision);
    yield* next(offered.decision, "yes");
    const planned = yield* fs.readFileString(at("prd.md"));
    yield* fs.writeFileString(at("prd.md"), planned + "\n## Share {#prd.share}\n\nShare a note.\n");
    const again = yield* Effect.map(start, requireDecision);
    expect(again.review).toEqual({
      checkpoint: "spec",
      sections: [
        {
          id: "spec.capture.sharing",
          line: expect.any(Number),
          implements: expect.arrayContaining(["prd.share"]),
        },
      ],
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("retrying a statements review whose answers were saved says to restart planning", () =>
  Effect.gen(function* () {
    const { fs, at, start, next, nextLive } = yield* fixtureWith(draft, () =>
      Effect.fail(new PlannerError({ call: "spec", reason: "unavailable" })),
    );
    const statements = yield* Effect.map(start, requireDecision);
    const answers = { "prd.capture#v1": "accept" };
    const failed = yield* Effect.flip(next(statements.decision, null, answers));
    expect(failed.code).toBe("plan-failed");
    const saved = yield* fs.readFileString(at("prd.md"));
    expect(saved).toContain("- Reloading keeps the note.");
    const retried = yield* Effect.flip(nextLive(statements.decision, null, answers));
    expect(retried).toMatchObject({
      code: "stale-decision",
      message: expect.stringContaining("Restart planning to keep those answers."),
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("an edit to prd.md while the planner writes the spec makes its decision stale", () =>
  Effect.gen(function* () {
    const { fs, at, start, next } = yield* fixtureWith(draft, (path) =>
      Effect.gen(function* () {
        const files = yield* FileSystem.FileSystem;
        const prdNow = yield* files.readFileString(path("prd.md")).pipe(Effect.orDie);
        yield* files
          .writeFileString(path("prd.md"), prdNow + "\nEdited while drafting.\n")
          .pipe(Effect.orDie);
        return spec;
      }),
    );
    const statements = yield* Effect.map(start, requireDecision);
    const refused = yield* Effect.flip(next(statements.decision, null, {}));
    expect(refused).toMatchObject({
      code: "stale-decision",
      message: expect.stringContaining(".cairn/prd.md"),
    });
    const kept = yield* fs.readFileString(at("prd.md"));
    expect(kept).toContain("Edited while drafting.");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a continuation that cannot mark its decision used leaves no successor behind", () =>
  Effect.gen(function* () {
    const { at, start, next } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const database = sqliteClient(at("cairn.db"));
    // Marking the decision used fails, as a process killed after the successor's insert would.
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`create trigger refuse_used before update of used_at on plan_decisions begin select raise(abort, 'refused'); end`;
    }).pipe(Effect.provide(database));
    yield* Effect.flip(next(statements.decision, null, {}));
    const live = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql<{
        id: string;
      }>`select id from plan_decisions where used_at is null and id != ${statements.decision}`;
    }).pipe(Effect.provide(database));
    expect(live).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "an interrupted approval does not take another decision's identical writes as its own",
  () =>
    Effect.gen(function* () {
      const { fs, at, start, next } = yield* fixture;
      const statements = yield* Effect.map(start, requireDecision);
      const specReview = yield* Effect.map(next(statements.decision, null), requireDecision);
      const first = yield* Effect.map(next(specReview.decision, "yes"), requireDecision);
      const copy = "d_copiedreview";
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`insert into plan_decisions(id,checkpoint,revision,payload,created_at) select ${copy},checkpoint,revision,payload,created_at from plan_decisions where id=${first.decision}`;
      }).pipe(Effect.provide(sqliteClient(at("cairn.db"))));
      // The first approval stops before it writes anything.
      yield* Effect.flip(
        next(first.decision, "yes").pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            rename: (from, to) =>
              to === at("manifest.json") ? Effect.die("simulated stop") : fs.rename(from, to),
          }),
        ),
      );
      const applied = yield* next(copy, "yes");
      expect(applied.kind).toBe("done");
      const retried = yield* Effect.flip(next(first.decision, "yes"));
      expect(retried.code).toBe("stale-decision");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("planning again leaves a task waiting on a person as it was, field for field", () =>
  Effect.gen(function* () {
    const { fs, at, start, next } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const reviewed = yield* Effect.map(
      next(statements.decision, null, { "prd.capture#v1": "accept" }),
      requireDecision,
    );
    const offered = yield* Effect.map(next(reviewed.decision, "yes"), requireDecision);
    yield* next(offered.decision, "yes");
    const decode = Schema.decodeEffect(Schema.fromJsonString(Manifest));
    const firstText = yield* fs.readFileString(at("manifest.json"));
    const first = yield* decode(firstText);
    // t1 runs and waits on a person: the events say so, and the manifest holds only the plan.
    const waiting =
      '{"ts":"2026-11-30T00:00:00.000Z","taskId":"t1","status":"running"}\n' +
      '{"ts":"2026-11-30T00:01:00.000Z","taskId":"t1","status":"blocked_on_human"}\n';
    yield* fs.writeFileString(at("events.jsonl"), waiting);
    const planned = yield* fs.readFileString(at("prd.md"));
    yield* fs.writeFileString(at("prd.md"), planned + "\n## Share {#prd.share}\n\nShare a note.\n");
    const again = yield* Effect.map(start, requireDecision);
    const tasks = yield* Effect.map(next(again.decision, "yes"), requireDecision);
    yield* next(tasks.decision, "yes");
    const afterText = yield* fs.readFileString(at("manifest.json"));
    const after = yield* decode(afterText);
    expect(Array.findFirst(after.tasks, ({ id }) => id === "t1")).toEqual(Array.head(first.tasks));
    expect(Array.length(after.tasks)).toBe(2);
    const events = yield* fs.readFileString(at("events.jsonl"));
    expect(events).toBe(waiting);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("an explicit --continue at a terminal refuses a spec.md edited after its decision", () =>
  Effect.gen(function* () {
    const { fs, at, start, next, continueAtTerminal, taskCalls } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const reviewed = yield* Effect.map(next(statements.decision, null, {}), requireDecision);
    yield* fs.writeFileString(at("spec.md"), spec + "\nEdited after the decision.\n");
    const result = yield* Effect.result(continueAtTerminal(reviewed.decision, "yes"));
    expect(Option.getOrUndefined(reportedError(result))).toMatchObject({
      code: "stale-decision",
      message: expect.stringContaining(".cairn/spec.md"),
    });
    const drafted = yield* Ref.get(taskCalls);
    expect(drafted).toBe(0);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "a task review declined at the terminal leaves no decision a later yes could approve",
  () =>
    Effect.gen(function* () {
      const { fs, at, stoppingAtNo } = yield* fixture;
      const questions = yield* Ref.make<ReadonlyArray<string>>([]);
      const before = yield* TestConsole.logLines;
      // The decline is handled: the run ends without the stopped continuation, and says nothing.
      yield* stoppingAtNo(["y", "n"], (question) => Ref.update(questions, Array.append(question)));
      const shown = yield* Ref.get(questions);
      expect(shown).toEqual([`${DRAFT_QUESTION} `, `${WRITE_QUESTION} `]);
      const after = yield* TestConsole.logLines;
      expect(Array.drop(after, Array.length(before))).not.toContain(
        "The manifest was not written.",
      );
      const open = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          checkpoint: string;
        }>`select checkpoint from plan_decisions where used_at is null and checkpoint != 'statements'`;
      }).pipe(Effect.provide(sqliteClient(at("cairn.db"))));
      expect(open).toEqual([]);
      const hasManifest = yield* fs.exists(at("manifest.json"));
      expect(hasManifest).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "a retry recovers files an earlier claim published even after another retry stopped",
  () =>
    Effect.gen(function* () {
      const { fs, at, start, next, taskCalls } = yield* fixture;
      const statements = yield* Effect.map(start, requireDecision);
      const reviewed = yield* Effect.map(next(statements.decision, null), requireDecision);
      const offered = yield* Effect.map(next(reviewed.decision, "yes"), requireDecision);
      const stoppingAt = (name: string) =>
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          rename: (from, to) =>
            to === at(name) ? Effect.die("simulated stop") : fs.rename(from, to),
        });
      // The first approval publishes the manifest, then stops.
      const first = yield* Effect.flip(next(offered.decision, "yes").pipe(stoppingAt("spec.md")));
      expect(first.changed).toContain(".cairn/manifest.json");
      // A retry recovers from it, then stops before it publishes anything itself.
      const second = yield* Effect.flip(
        next(offered.decision, "yes").pipe(stoppingAt("manifest.json")),
      );
      expect(second.code).toBe("internal");
      const third = yield* next(offered.decision, "yes");
      expect(third.kind).toBe("done");
      const drafted = yield* Ref.get(taskCalls);
      expect(drafted).toBe(1);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a retry recovers a file whose publication the stopped claim never committed", () =>
  Effect.gen(function* () {
    const { fs, at, start, next } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const reviewed = yield* Effect.map(next(statements.decision, null), requireDecision);
    const offered = yield* Effect.map(next(reviewed.decision, "yes"), requireDecision);
    yield* Effect.flip(
      next(offered.decision, "yes").pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          rename: (from, to) =>
            to === at("spec.md") ? Effect.die("simulated stop") : fs.rename(from, to),
        }),
      ),
    );
    // As a process killed after renaming manifest.json, before its journal commit, leaves it: the
    // rename's inode still outstanding, nothing recorded as published, and no outcome.
    const manifest = yield* fs.stat(at("manifest.json"));
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{
        claim: string;
      }>`select claim from plan_decisions where id=${offered.decision}`;
      const claim = row?.claim ?? "";
      yield* sql`update operations set changed='[]',outcome=null,ended_at=null,owner_pid=999999,owner_birth=null where id=${claim}`;
      yield* sql`insert into operation_replacements(operation_id,path,device,inode) values(${claim},'.cairn/manifest.json',${manifest.dev},${Option.getOrElse(manifest.ino, () => 0)})`;
    }).pipe(Effect.provide(sqliteClient(at("cairn.db"))));
    // The killed process renews its lease no more; its claim is taken once the lease lapses.
    yield* TestClock.adjust(Duration.seconds(31));
    const resumed = yield* next(offered.decision, "yes");
    expect(resumed.kind).toBe("done");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a claim whose owner this process cannot see is not taken while its lease is fresh", () =>
  Effect.gen(function* () {
    const { fs, at, start, next } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const reviewed = yield* Effect.map(next(statements.decision, null), requireDecision);
    const offered = yield* Effect.map(next(reviewed.decision, "yes"), requireDecision);
    yield* Effect.flip(
      next(offered.decision, "yes").pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          rename: (from, to) =>
            to === at("spec.md") ? Effect.die("simulated stop") : fs.rename(from, to),
        }),
      ),
    );
    // As the claim looks from a container while the host's process still holds it: its PID is
    // not visible here, it has no outcome, and its owner renewed the lease just now.
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = yield* Clock.currentTimeMillis;
      yield* sql`update operations set outcome=null,ended_at=null,owner_pid=2147483647,owner_birth=null,renewed_at=${now}
        where id=(select claim from plan_decisions where id=${offered.decision})`;
    }).pipe(Effect.provide(sqliteClient(at("cairn.db"))));
    yield* TestClock.adjust(Duration.seconds(30));
    const held = yield* Effect.flip(next(offered.decision, "yes"));
    expect(held.code).toBe("decision-used");
    yield* TestClock.adjust(Duration.seconds(1));
    const resumed = yield* next(offered.decision, "yes");
    expect(resumed.kind).toBe("done");
  }).pipe(Effect.provide(NodeServices.layer)),
);

/**
 * A spawner whose every probe of an owner's start time first runs `meanwhile`, then answers
 * `birth`: a seam between a liveness check reading a lease and what is done with its answer.
 */
const probing = (birth: string, meanwhile: Effect.Effect<void>) =>
  Effect.gen(function* () {
    const real = yield* ChildProcessSpawner.ChildProcessSpawner;
    return ChildProcessSpawner.make(() =>
      meanwhile.pipe(
        Effect.andThen(
          real.spawn(
            ChildProcess.make(process.execPath, [
              "-e",
              "process.stdout.write(process.argv[1])",
              birth,
            ]),
          ),
        ),
      ),
    );
  });
/**
 * Makes the operation that claimed `decision` look stopped: no outcome, a lease that lapsed and
 * this process's PID, which now belongs to a process with another start time. Returns the
 * renewal its owner, still alive, makes while another process decides it is gone.
 */
const looksStopped = (database: string, decision: string) =>
  Effect.gen(function* () {
    const connection = sqliteClient(database);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = yield* Clock.currentTimeMillis;
      yield* sql`update operations set outcome=null,ended_at=null,owner_pid=${process.pid},owner_origin=null,owner_birth='Sun Nov 29 08:00:00 2026',renewed_at=${now}
        where id=(select claim from plan_decisions where id=${decision})`;
    }).pipe(Effect.provide(connection));
    yield* TestClock.adjust(Duration.seconds(31));
    const renew = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = yield* Clock.currentTimeMillis;
      yield* sql`update operations set renewed_at=${now} where id=(select claim from plan_decisions where id=${decision})`;
    }).pipe(Effect.provide(connection), Effect.orDie);
    return yield* probing("Mon Nov 30 12:00:00 2026", renew);
  });

it.effect("a claim whose owner renews its lease while its takeover is decided is not taken", () =>
  Effect.gen(function* () {
    const { fs, at, start, next } = yield* fixture;
    const statements = yield* Effect.map(start, requireDecision);
    const reviewed = yield* Effect.map(next(statements.decision, null), requireDecision);
    const offered = yield* Effect.map(next(reviewed.decision, "yes"), requireDecision);
    yield* Effect.flip(
      next(offered.decision, "yes").pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          rename: (from, to) =>
            to === at("spec.md") ? Effect.die("simulated stop") : fs.rename(from, to),
        }),
      ),
    );
    const spawner = yield* looksStopped(at("cairn.db"), offered.decision);
    const held = yield* Effect.flip(
      next(offered.decision, "yes").pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
    );
    expect(held.code).toBe("decision-used");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "another task review whose owner renews its lease while it is judged is not interrupted",
  () =>
    Effect.gen(function* () {
      const { fs, at, start, next } = yield* fixture;
      const statements = yield* Effect.map(start, requireDecision);
      const specReview = yield* Effect.map(next(statements.decision, null), requireDecision);
      const first = yield* Effect.map(next(specReview.decision, "yes"), requireDecision);
      const second = "d_renewedreview";
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`insert into plan_decisions(id,checkpoint,revision,payload,created_at) select ${second},checkpoint,revision,payload,created_at from plan_decisions where id=${first.decision}`;
      }).pipe(Effect.provide(sqliteClient(at("cairn.db"))));
      // The first review is claimed and stops before it publishes anything.
      yield* Effect.flip(
        next(first.decision, "yes").pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            rename: () => Effect.die("simulated stop"),
          }),
        ),
      );
      const spawner = yield* looksStopped(at("cairn.db"), first.decision);
      const busy = yield* Effect.flip(
        next(second, "yes").pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ),
      );
      const outcome = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`select o.outcome from operations o join plan_decisions d on d.claim=o.id where d.id=${first.decision}`;
      }).pipe(Effect.provide(sqliteClient(at("cairn.db"))));
      expect({ code: busy.code, outcome }).toEqual({
        code: "decision-busy",
        outcome: [{ outcome: null }],
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);
