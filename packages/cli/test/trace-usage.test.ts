import {
  defaultConfig,
  emptyBackfill,
  Event,
  Manifest,
  SessionId,
  TaskId,
  Trace,
  TraceShared,
} from "@prddd/contract";
import { GitCommit } from "@prddd/core/derive";
import { rollupOf } from "@prddd/core/rollup";
import { traceOf } from "@prddd/core/trace";
import type { UsageInput } from "@prddd/core/trace-usage";
import { Share } from "@prddd/core/usage";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Record,
  Schema,
  String,
  Struct,
} from "effect";
import { Command } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { TestConsole } from "effect/testing";

import { status, statusCommand } from "../src/commands/status.ts";
import { Git } from "../src/git.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { TraceStore } from "../src/trace-store.ts";

const decodeManifest = Schema.decodeUnknownSync(Manifest);
const decodeEvents = Schema.decodeUnknownSync(Schema.Array(Event));
const decodeTrace = Schema.decodeUnknownSync(Trace);
const encodeLocal = Schema.encodeSync(Trace);
const encodeShared = Schema.encodeSync(TraceShared);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const AnyRecord = Schema.Record(Schema.String, Schema.Any);
const decodeAny = Schema.decodeUnknownSync(AnyRecord);
const decodeAnyJson = Schema.decodeUnknownSync(Schema.fromJsonString(AnyRecord));
/** An encoded trace as plain data, so a test can ask which keys it has. */
const plain = (encoded: unknown) => decodeAny(decodeJson(encodeJson(encoded)));
const time = (iso: string) => DateTime.makeUnsafe(iso);

const PRD = "# Product {#prd.product}\n\n## Store {#prd.store}\n";
const SPEC = "# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: `prd.store`\n";

const taskOf = (number: number) => ({
  branch: `plan/0${number}-task`,
  commits: [],
  dependsOn: [],
  files: ["src/store.ts"],
  humanGate: { reasons: [], required: false },
  id: `t${number}`,
  model: "sonnet",
  parent: null,
  prdSections: ["prd.store"],
  reasoning: "high",
  sessions: [],
  specSections: ["spec.store"],
  status: "pending",
  title: `Title of t${number}`,
  worktree: null,
});

const manifest = decodeManifest({
  baseBranch: "main",
  feature: "product",
  tasks: [taskOf(1), taskOf(2)],
  version: 1,
});

/** A call of a model the catalog prices at 3, 1 and 4 dollars a million: 1.8 + 0.4 + 1.0 = 3.2 dollars. */
const call = {
  at: "2026-11-05T10:30:00.000Z",
  cachedInput: 400_000,
  callKey: "2026-11-05T10:30:00.000Z:1650000",
  input: 1_000_000,
  model: "small",
  output: 250_000,
  reasoning: "high",
  reasoningTokens: 100,
  sessionId: "s_attempt1",
};
const CALL_USD = 3.2;

const catalog = {
  models: [
    {
      description: "",
      harnesses: [],
      id: "small",
      name: "small",
      prices: [
        {
          cachedInputPerMTok: 1,
          effective: "2026-05-01",
          inputPerMTok: 3,
          outputPerMTok: 4,
          source: "test rate card",
        },
      ],
      provider: "test",
      reasoning: [],
      routes: ["api"],
    },
  ],
  version: "1",
} satisfies UsageInput["catalog"];

const subscription = {
  exclusive: true,
  fee: { amount: 200, currency: "USD", period: "month", share: 0.5 },
  harness: "codex",
  id: "codex-pro",
} satisfies UsageInput["subscriptions"][number];

const session = {
  agent: "codex",
  endedAt: time("2026-11-05T11:00:00.000Z"),
  id: "s_attempt1",
  parentId: null,
  purpose: null,
  startedAt: time("2026-11-05T10:00:00.000Z"),
  taskId: "t1",
};

const reading = (observedAt: string, usedPercent: number) => ({
  allowanceId: "codex-pro:codex-10080m",
  observedAt: time(observedAt),
  resetsAt: time("2026-11-12T00:00:00.000Z"),
  sessionId: "s_attempt1",
  usedPercent,
  windowMinutes: 10080,
});

const stored = {
  allocations: [],
  calls: [call],
  catalog,
  now: time("2026-12-02T00:00:00.000Z"),
  sessions: [session],
  snapshots: [reading("2026-11-05T10:05:00.000Z", 10), reading("2026-11-05T10:55:00.000Z", 14)],
  subscriptions: [subscription],
} satisfies UsageInput;

/** t1's one attempt, which ran in `s_attempt1`. */
const attemptEvents = (route: "subscription" | "api", cost?: number) =>
  decodeEvents([
    { status: "running", taskId: "t1", ts: "2026-11-05T10:00:00Z", session: "s_attempt1", route },
    {
      status: "done",
      taskId: "t1",
      ts: "2026-11-05T11:00:00Z",
      session: "s_attempt1",
      route,
      ...(cost === undefined ? {} : { cost }),
    },
  ]);

const traceWith = (
  usage?: UsageInput,
  events: ReadonlyArray<Event> = [],
  config: typeof defaultConfig = defaultConfig,
) =>
  traceOf({
    backfill: emptyBackfill,
    commits: [],
    config,
    events,
    judgments: [],
    manifest,
    notes: [],
    prd: PRD,
    rollup: rollupOf,
    spec: SPEC,
    specIndex: [],
    ...(usage === undefined ? {} : { usage }),
  });

const taskUsage = (trace: ReturnType<typeof traceWith>, id: string) =>
  Option.getOrThrow(Array.findFirst(trace.tasks, (task) => task.id === id)).usage;

it("a trace written before usage was carried decodes with no attempts and an unknown estimate", () => {
  const encoded = encodeLocal(traceWith());
  const old = {
    ...Struct.omit(encoded, ["account"]),
    tasks: Array.map(encoded.tasks, (task) =>
      Struct.omit(task, ["attempts", "terminal", "usage", "usageEvents"]),
    ),
  };
  const decoded = decodeTrace(old);
  expect(decoded.account).toEqual([]);
  expect(Array.map(decoded.tasks, ({ attempts }) => attempts)).toEqual([[], []]);
  expect(decoded.tasks[0]?.usage).toEqual({
    allowance: [],
    allocated: null,
    apiEstimate: {
      assumptions: [],
      coverage: { calls: 0, priced: 0 },
      excluded: [],
      sources: [],
      usd: null,
    },
    billed: { unknownAttempts: 0, usd: null },
    sessions: [],
  });
});

it("a subscription session has an API-equivalent estimate while billed cost stays null", () => {
  const trace = traceWith(stored, attemptEvents("subscription"));
  const usage = taskUsage(trace, "t1");
  expect(usage.billed).toEqual({ unknownAttempts: 0, usd: null });
  expect(usage.apiEstimate.usd).toBe(CALL_USD);
  expect(usage.apiEstimate.coverage).toEqual({ calls: 1, priced: 1 });
  expect(usage.sessions).toEqual([
    {
      billed: null,
      byModel: [
        {
          cacheWrite: null,
          cachedInput: 400_000,
          input: 1_000_000,
          model: "small",
          output: 250_000,
          reasoning: "high",
          reasoningTokens: 100,
        },
      ],
      estimate: usage.apiEstimate,
      purpose: "attempt",
      session: "s_attempt1",
      share: 1,
    },
  ]);
  expect(trace.tasks[0]?.attempts).toHaveLength(1);
  expect(taskUsage(trace, "t2").sessions).toEqual([]);
});

it("an attempt that was billed gives the task a billed cost, and one with no cost is unknown", () => {
  const billed = taskUsage(traceWith(stored, attemptEvents("api", 1.25)), "t1");
  expect(billed.billed).toEqual({ unknownAttempts: 0, usd: 1.25 });
  expect(billed.sessions[0]?.billed).toBe(1.25);
  const unknown = taskUsage(traceWith(undefined, attemptEvents("api")), "t1");
  expect(unknown.billed).toEqual({ unknownAttempts: 1, usd: null });
  expect(unknown.apiEstimate.usd).toBeNull();
});

it("a cost the catalog priced is not billed, and a metered session takes no part of the fee", () => {
  const priced = Struct.assign(defaultConfig, {
    routing: Struct.assign(defaultConfig.routing, { catalog }),
  });
  const events = decodeEvents([
    {
      status: "running",
      taskId: "t1",
      ts: "2026-11-05T10:00:00Z",
      session: "s_attempt1",
      route: "api",
      model: "small",
    },
    {
      status: "done",
      taskId: "t1",
      ts: "2026-11-05T11:00:00Z",
      route: "api",
      usage: { input: 1_000_000, cachedInput: 0, cacheWrite: null, output: 0, reasoning: null },
    },
  ]);
  const trace = traceWith(Struct.assign(stored, { snapshots: [] }), events, priced);
  expect(trace.tasks[0]?.attempts[0]).toMatchObject({ cost: 3, costSource: "priced" });
  const usage = taskUsage(trace, "t1");
  expect(usage.billed).toEqual({ unknownAttempts: 1, usd: null });
  expect(usage.allocated).toBeNull();
});

it("the account, the allowance share and the allocated fee come from the same stored usage", () => {
  const trace = traceWith(stored, attemptEvents("subscription"));
  const usage = taskUsage(trace, "t1");
  expect(usage.allowance).toHaveLength(1);
  expect(usage.allowance[0]).toMatchObject({
    allowance: "codex-pro:codex-10080m",
    percent: 4,
  });
  // Half of a 200 dollar month, all of it this task's, and the month has ended.
  expect(usage.allocated).toMatchObject({ currency: "USD", provisional: false, usd: 100 });
  expect(trace.account).toMatchObject([
    { allowance: "codex-pro:codex-10080m", remainingPercent: 86, usedPercent: 14 },
  ]);
  const open = taskUsage(
    traceWith(Struct.assign(stored, { now: time("2026-11-20T00:00:00.000Z") }), []),
    "t1",
  );
  expect(open.allocated).toMatchObject({ provisional: true, usd: 100 });
});

it("the shared variant has no account and no allowance share, and the local one has both", () => {
  const trace = traceWith(stored, attemptEvents("subscription"));
  const local = plain(encodeLocal(trace));
  const shared = plain(encodeShared(trace));
  expect(Record.has(local, "account")).toBe(true);
  expect(Record.has(shared, "account")).toBe(false);
  const usageKeys = (encoded: typeof local) =>
    Array.flatMap(encoded.tasks, (task: typeof local) => Record.keys(task.usage));
  expect(usageKeys(local)).toContain("allowance");
  expect(usageKeys(local)).toContain("allocated");
  expect(usageKeys(shared)).not.toContain("allowance");
  expect(usageKeys(shared)).not.toContain("allocated");
  expect(shared.tasks[0].usage.apiEstimate.usd).toBe(CALL_USD);
});

const commit = (sha: string) => ({
  branch: "plan/01-task",
  files: ["src/store.ts"],
  onBase: false,
  parents: [],
  sections: [],
  session: "s_attempt1",
  sha,
  subject: "Add the store",
  taskId: "t1",
});
const decodeCommits = Schema.decodeUnknownSync(Schema.Array(GitCommit));

it("a session that two commits name, or a call that is stored twice, counts once", () => {
  const commits = decodeCommits([commit(String.repeat(40)("a")), commit(String.repeat(40)("b"))]);
  const trace = traceOf({
    backfill: emptyBackfill,
    commits,
    config: defaultConfig,
    events: [],
    judgments: [],
    manifest,
    notes: [],
    prd: PRD,
    rollup: rollupOf,
    spec: SPEC,
    specIndex: [],
    usage: Struct.assign(stored, { calls: [call, call] }),
  });
  expect(trace.tasks[0]?.commits).toHaveLength(2);
  const usage = taskUsage(trace, "t1");
  expect(Array.map(usage.sessions, ({ session: id }) => id)).toEqual(["s_attempt1"]);
  expect(usage.apiEstimate.usd).toBe(CALL_USD);
});

it("a call with no price leaves the estimate partial and the fee unallocated", () => {
  const unpriced = Struct.assign(stored, {
    calls: [call, Struct.assign(call, { callKey: "other", model: "unlisted" })],
  });
  const usage = taskUsage(traceWith(unpriced), "t1");
  expect(usage.apiEstimate.usd).toBe(CALL_USD);
  expect(usage.apiEstimate.coverage).toEqual({ calls: 2, priced: 1 });
  expect(usage.allocated).toBeNull();
  const none = Struct.assign(stored, { calls: [Struct.assign(call, { model: "unlisted" })] });
  expect(taskUsage(traceWith(none), "t1").apiEstimate.usd).toBeNull();
});

it("a session with no allowance reading is on a subscription only when one plan has its harness", () => {
  const unread = Struct.assign(stored, { snapshots: [] });
  expect(taskUsage(traceWith(unread), "t1").allocated).toMatchObject({ usd: 100 });
  const twin = Struct.assign(subscription, { id: "codex-team" });
  const ambiguous = Struct.assign(unread, { subscriptions: [subscription, twin] });
  expect(taskUsage(traceWith(ambiguous), "t1").allocated).toBeNull();
});

it.prop(
  "a shared session counts for each task by its share, and the allocated fee follows",
  [Share],
  ([share]) => {
    const usage = Struct.assign(stored, {
      allocations: Array.appendAll(
        [{ sessionId: "s_attempt1", share, taskId: "t1" }],
        share < 1 ? [{ sessionId: "s_attempt1", share: 1 - share, taskId: "t2" }] : [],
      ),
    });
    const trace = traceWith(usage);
    const first = taskUsage(trace, "t1");
    expect(first.sessions[0]?.share).toBe(share);
    expect(first.apiEstimate.usd).toBeCloseTo(CALL_USD * share, 5);
    expect(first.allocated?.usd).toBeCloseTo(100 * share, 5);
    expect(first.allowance[0]?.percent).toBeCloseTo(4 * share, 5);
    if (share < 1) {
      const second = taskUsage(trace, "t2");
      expect(second.apiEstimate.usd).toBeCloseTo(CALL_USD * (1 - share), 5);
    }
  },
);

/** A fresh main checkout with a plan, a subscription in its config and a git history, as `prd status` reads it. */
const inCheckout = <A, E, R>(
  body: (root: string) => Effect.Effect<A, E, R | FileSystem.FileSystem | MainCheckout | Git>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, ".cairn"), { recursive: true });
      yield* Effect.forEach(
        Record.toEntries({
          "config.json": encodeJson({ subscriptions: [subscription] }),
          "manifest.json": encodeJson({
            baseBranch: "main",
            feature: "product",
            tasks: [taskOf(1)],
            version: 1,
          }),
          "prd.md": PRD,
          "spec.md": SPEC,
        }),
        ([name, content]) => fs.writeFileString(path.join(root, ".cairn", name), content),
      );
      yield* Effect.forEach(
        [
          ["init", "--quiet", "--initial-branch=main"],
          [
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "First commit",
          ],
        ],
        (args) => spawner.string(ChildProcess.make("git", args, { cwd: root })),
        { discard: true },
      );
      yield* TraceStore.use((store) =>
        store.put({
          agent: "codex",
          calls: [Struct.omit(call, ["sessionId"])],
          endedAt: session.endedAt,
          id: SessionId.make("s_attempt1"),
          log: "{}\n",
          model: null,
          parentId: null,
          purpose: null,
          redactions: {},
          snapshots: Array.map(stored.snapshots, Struct.omit(["sessionId"])),
          startedAt: session.startedAt,
          taskId: TaskId.make("t1"),
        }),
      ).pipe(Effect.provide(TraceStore.layer.pipe(Layer.provide(MainCheckout.fixed(root)))));
      return yield* body(root).pipe(
        Effect.provide(Layer.mergeAll(MainCheckout.fixed(root), Git.memory())),
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer));

/** The JSON the console printed at `index`, as plain data. */
const printedAt = (index: number) =>
  Effect.map(TestConsole.logLines, (lines) =>
    decodeAnyJson(Option.getOrThrow(Array.get(lines, index))),
  );

it.effect("prd status --json has no account and no allowance share, and --private has both", () =>
  inCheckout(() =>
    Effect.gen(function* () {
      yield* status({ json: true });
      yield* status({ json: true, private: true });
      const shared = yield* printedAt(0);
      const local = yield* printedAt(1);
      expect(Record.has(shared, "account")).toBe(false);
      expect(Record.has(shared.tasks[0].usage, "allowance")).toBe(false);
      expect(Record.has(shared.tasks[0].usage, "allocated")).toBe(false);
      expect(shared.tasks[0].usage.sessions).toHaveLength(1);
      expect(local.account).toMatchObject([
        { allowance: "codex-pro:codex-10080m", usedPercent: 14 },
      ]);
      expect(local.tasks[0].usage.allowance).toMatchObject([{ percent: 4 }]);
    }),
  ),
);

const run = (args: ReadonlyArray<string>) =>
  Command.runWith(statusCommand, { version: "test" })(args);

it.effect("the status command takes --private only with --json", () =>
  inCheckout(() =>
    Effect.gen(function* () {
      yield* run(["--json"]);
      yield* run(["--json", "--private"]);
      const shared = yield* printedAt(0);
      const local = yield* printedAt(1);
      expect(Record.has(shared, "account")).toBe(false);
      expect(Record.has(local, "account")).toBe(true);
      const error = yield* Effect.flip(run(["--private"]));
      expect(error.message).toContain("--private needs --json");
    }),
  ),
);
