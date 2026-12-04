import {
  EventStatus,
  StatusEvent,
  Manifest,
  ParticipantKind,
  SessionId,
  SpecSectionId,
  TaskId,
  TaskStatus,
  emptyBackfill,
} from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { setupEffect } from "@xstate/effect";
import { assertTestCoverage, mergeEventGenerators, propertyTest, replayTest } from "@xstate/test";
import type { TestSut, TestSutSession } from "@xstate/test";
import { eventsFromSchemas, fromEffectSchema } from "@xstate/test/effect-schema";
import {
  Array,
  Context,
  DateTime,
  Effect,
  Match,
  Number,
  Option,
  Random,
  Ref,
  Schema,
  Scope,
  Struct,
} from "effect";
import type { EventFrom, SnapshotFrom } from "xstate";

// Core takes plain values and the Git service is the CLI's (spec.package-layout); a package
// dependency would make a cycle, so the test reads the in-memory layer by path.
import { Git, GitHistory } from "../../cli/src/git.ts";
import { derive } from "../src/derive.ts";
import type { GateConfig } from "../src/gates.ts";
import { agentApproves, landingSkipsGate } from "./fixtures/derive-gate.ts";

/**
 * The model of one task's inputs (see spec.testing.derivation-model): what an orchestrator writes
 * to `events.jsonl` and what git shows. It keeps facts, not a running status: the reports so far,
 * whether any commit was made, whether one the base reaches or one only on the branch touched a
 * gated path, and whether the task landed. Once it has landed, only the commits the base reaches
 * are the task's, so a commit made on the branch after a landing gates nothing until it lands too.
 * After every event it replays the reports from the start under those facts.
 */
const Report = Schema.Struct({ actor: ParticipantKind, status: EventStatus });
type Report = typeof Report.Type;

const Facts = Schema.Struct({
  committed: Schema.Boolean,
  /** A commit the base reaches touched a gated path. */
  baseGated: Schema.Boolean,
  /** A commit on the branch that no landing has reached yet touched a gated path. */
  branchGated: Schema.Boolean,
  landed: Schema.Boolean,
  reports: Schema.Array(Report),
});
type Facts = typeof Facts.Type;

/** What a report does from a status, written from prd.orchestrator-contract and prd.human-gates. */
const lifecycle = (gated: boolean, from: TaskStatus, report: Report): Option.Option<TaskStatus> => {
  const finished: Option.Option<TaskStatus> =
    from === "running" ? Option.some(gated ? "blocked_on_human" : "done") : Option.none();
  return Match.value(report.status).pipe(
    Match.when("pending", () => Option.none()),
    Match.when("running", () =>
      from === "pending" || from === "failed" ? Option.some("running" as const) : Option.none(),
    ),
    // A gated task reported done stops for a human, and only a human's done takes it on.
    Match.when("done", () =>
      from === "blocked_on_human" && report.actor === "human"
        ? Option.some("done" as const)
        : finished,
    ),
    Match.when("blocked_on_human", () => finished),
    Match.when("failed", () =>
      from === "running" ? Option.some("failed" as const) : Option.none(),
    ),
    Match.exhaustive,
  );
};

interface Replayed {
  readonly status: TaskStatus;
  readonly warnings: number;
}

const warned = (replayed: Replayed): Replayed =>
  Struct.evolve(replayed, { warnings: Number.increment });

/**
 * A landing in git lands the task from any status; no report can. Only `done` says a human
 * approved a gated task, so a gated task that lands from anywhere else warns.
 */
const land = (gated: boolean, replayed: Replayed): Replayed => {
  const landed = Struct.evolve(replayed, { status: () => "landed" as const });
  return gated && replayed.status !== "done" ? warned(landed) : landed;
};

/**
 * The status and the number of warnings the facts give. A report the lifecycle does not allow is a
 * warning, and a task that has landed in git lands after its reports.
 */
const unreported: Replayed = { status: "pending", warnings: 0 };

/** Whether the task's commits gate it: the landed ones once it landed, else every one. */
const gatedOf = (facts: Facts): boolean => (facts.landed ? facts.baseGated : facts.branchGated);

const replay = (facts: Facts): Replayed => {
  const gated = gatedOf(facts);
  const reported = Array.reduce(facts.reports, unreported, (replayed, report) =>
    Option.match(lifecycle(gated, replayed.status, report), {
      onNone: () => warned(replayed),
      onSome: (status) => Struct.evolve(replayed, { status: () => status }),
    }),
  );
  return facts.landed ? land(gated, reported) : reported;
};

const after = (facts: Facts) => ({ context: facts, target: replay(facts).status });

/** Every status takes every event the same way, each state with transitions of its own. */
const on = () => ({
  committed: ({ context, event }: { context: Facts; event: { readonly gated: boolean } }) =>
    after(
      Struct.evolve(context, {
        branchGated: (gated) => gated || event.gated,
        committed: () => true,
      }),
    ),
  // A merge reaches the commits the task has; with none, nothing lands.
  merged: ({ context }: { context: Facts }) =>
    after(
      context.committed
        ? Struct.evolve(context, {
            baseGated: (gated) => gated || context.branchGated,
            branchGated: () => false,
            landed: () => true,
          })
        : context,
    ),
  reported: ({ context, event }: { context: Facts; event: Report }) =>
    after(
      Struct.evolve(context, {
        reports: (reports) => Array.append(reports, { actor: event.actor, status: event.status }),
      }),
    ),
  // The squash commit changes what the branch's commits not yet landed changed.
  squashed: ({ context }: { context: Facts }) =>
    after(
      Struct.evolve(context, {
        baseGated: (gated) => gated || context.branchGated,
        branchGated: () => false,
        landed: () => true,
      }),
    ),
});

const derivationModel = setupEffect({
  schemas: {
    context: Facts,
    events: {
      committed: Schema.Struct({ gated: Schema.Boolean }),
      merged: Schema.Struct({}),
      reported: Report,
      squashed: Schema.Struct({}),
    },
  },
}).createMachine({
  context: {
    baseGated: false,
    branchGated: false,
    committed: false,
    landed: false,
    reports: [],
  },
  id: "derivation",
  initial: "pending",
  states: {
    blocked_on_human: { on: on() },
    done: { on: on() },
    failed: { on: on() },
    landed: { on: on() },
    pending: { on: on() },
    running: { on: on() },
  },
});

const TASK = "t1";
const BRANCH = "cairn-mvp/01-derive";
const MIGRATION = "db/migrations/001-init.sql";
const PLAIN = "packages/core/src/plain.ts";
const config: GateConfig = { humanPaths: ["**/migrations/**"] };

/** One task, ungated in the plan, so only a commit can gate it. */
const manifest = Schema.decodeSync(Manifest)({
  baseBranch: "main",
  feature: "cairn-mvp",
  tasks: [
    {
      branch: BRANCH,
      dependsOn: [],
      files: [PLAIN],
      humanGate: { reasons: [], required: false },
      id: TASK,
      model: "sonnet",
      parent: null,
      prdSections: ["prd.orchestrator-contract"],
      reasoning: "low",
      specSections: ["spec.status.derivation"],
      title: "Derive me",
      worktree: null,
    },
  ],
  version: 1,
});

/** The trailers an orchestrator writes on every commit of the task. */
const trailers = {
  sections: [SpecSectionId.make("spec.status.derivation")],
  session: SessionId.make("s_abc123"),
  taskId: TaskId.make(TASK),
};

type Model = typeof derivationModel;
type ModelEvent = EventFrom<Model>;

/** What a read compares: the task's status and how many warnings derivation gave. */
const projectModel = (snapshot: SnapshotFrom<Model>): Replayed => ({
  status: snapshot.value,
  warnings: replay(snapshot.context).warnings,
});

const actorOf = (kind: ParticipantKind) => (kind === "human" ? "human:ben" : "agent:codex");

const makeSession = Effect.gen(function* () {
  const git = yield* Git;
  const history = yield* GitHistory;
  yield* history.branch(BRANCH, manifest.baseBranch);
  const lines = yield* Ref.make<ReadonlyArray<StatusEvent>>([]);
  const reads = yield* Ref.make(0);

  const write = Match.type<ModelEvent>().pipe(
    Match.discriminator("type")("reported", ({ actor, status }) =>
      Ref.update(lines, (written) =>
        Array.append(
          written,
          Schema.decodeSync(StatusEvent)({
            actor: actorOf(actor),
            status,
            taskId: TASK,
            // Each line is a second after the one before.
            ts: DateTime.formatIso(DateTime.makeUnsafe(written.length * 1000)),
          }),
        ),
      ),
    ),
    Match.discriminator("type")("committed", ({ gated }) =>
      history.commit(
        BRANCH,
        Struct.assign(trailers, { files: [gated ? MIGRATION : PLAIN], subject: "Commit" }),
      ),
    ),
    Match.discriminator("type")("merged", () => history.merge(BRANCH, manifest.baseBranch)),
    Match.discriminator("type")("squashed", () =>
      history.squash(BRANCH, manifest.baseBranch, Struct.assign(trailers, { subject: "Squash" })),
    ),
    Match.exhaustive,
  );
  const perform = (event: ModelEvent) => Effect.asVoid(write(event));

  // The order of lines in the file must not matter, so every read shuffles them first.
  const read = Effect.gen(function* () {
    const seed = yield* Ref.getAndUpdate(reads, Number.increment);
    const shuffled = yield* Ref.get(lines).pipe(
      Effect.flatMap(Random.shuffle),
      Random.withSeed(seed),
    );
    const commits = yield* git.log(manifest, emptyBackfill);
    const derived = derive(manifest, [], config, shuffled, commits, emptyBackfill);
    return {
      status: Option.match(Array.head(derived.tasks), {
        onNone: () => "pending" as const,
        onSome: ({ status }) => status,
      }),
      warnings: derived.warnings.length,
    } satisfies Replayed;
  });

  return { perform, read };
});

/**
 * The test's services, for the effects `@xstate/test` runs outside the test's fiber. `Effect.context`
 * captures the whole context, and `it.effect` runs the test in a `Scope`, so it is left behind: an effect run later
 * acquires in a scope of its own and never in the test's (see the Effect checklist, "Resources and scopes").
 */
const callerContext = Effect.context().pipe(Effect.map(Context.omit(Scope.Scope)));

const sutIn = (services: Context.Context<never>) => {
  const runWith = Effect.runPromiseWith(services);
  const sut: TestSut<SnapshotFrom<Model>, ModelEvent> = {
    create: () =>
      runWith(
        makeSession.pipe(
          Effect.provide(Git.memory(manifest.baseBranch)),
          Effect.map(
            ({ perform, read }) =>
              ({
                read: () => runWith(read),
                send: (event) => runWith(perform(event)),
              }) satisfies TestSutSession<SnapshotFrom<Model>, ModelEvent>,
          ),
        ),
      ),
    projectModel,
  };
  return sut;
};

// A landing or a commit acts on the reports before it, so a report is as likely as the other three
// together; otherwise few runs reach `done` and its transitions go untaken. A landing ends the
// task from any status, so each is half as likely as a commit, or few runs stay unlanded long
// enough to take a transition out of `failed` or `blocked_on_human`.
const landing = { generate: fromEffectSchema(Schema.Struct({})), weight: 0.5 };
const events = mergeEventGenerators(eventsFromSchemas(derivationModel), {
  merged: landing,
  reported: { generate: fromEffectSchema(Report), weight: 3 },
  squashed: landing,
});

it.effect("derive gives the status and warnings a model of its inputs gives", () =>
  Effect.gen(function* () {
    const services = yield* callerContext;
    const sut = sutIn(services);
    const { coverage } = yield* Effect.promise(() =>
      propertyTest(derivationModel, { events, maxCommands: 16, numRuns: 300, seed: 1, sut }),
    );
    assertTestCoverage(coverage, { transitions: 1 });
    // A transition function's transition is "unknown" until taken, and the ratio above skips it.
    expect(coverage.transitions.unknown).toStrictEqual([]);
  }),
);

// The shrunk failure of a derive that let an agent's done approve a gated task.
it.effect("an agent's done after a migration commit leaves the task blocked on a human", () =>
  Effect.gen(function* () {
    const services = yield* callerContext;
    yield* Effect.promise(() =>
      replayTest(derivationModel, agentApproves, { expect: "pass", sut: sutIn(services) }),
    );
  }),
);

// The shrunk failure of a derive that dropped a merged commit's paths from the gate.
it.effect("a merge does not take a migration out of the gate", () =>
  Effect.gen(function* () {
    const services = yield* callerContext;
    yield* Effect.promise(() =>
      replayTest(derivationModel, landingSkipsGate, { expect: "pass", sut: sutIn(services) }),
    );
  }),
);
