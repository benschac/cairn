import { Effect, Schema } from "effect";
import { VariantSchema } from "effect/schema";

import { Attempt } from "./attempts.ts";
import { TaskEvent, UsageEvent } from "./events.ts";
import {
  PrdSectionId,
  SectionId,
  Slug,
  SpecSectionId,
  StatementId,
  TaskId,
  TestId,
} from "./ids.ts";
import { Judgment } from "./judgments.ts";
import { HumanGate, ManifestTask, Reasoning, SectionStatus } from "./manifest.ts";
import { Note } from "./note.ts";
import { SessionId, Sha } from "./trailers.ts";

export const TraceSection = Schema.Struct({
  human: Schema.Boolean,
  id: SectionId,
  keys: Schema.Struct({
    context: Schema.Array(PrdSectionId),
    defers: Schema.Array(PrdSectionId),
    dependsOn: Schema.Array(SpecSectionId),
    files: Schema.Array(Schema.String),
    implements: Schema.Array(PrdSectionId),
  }),
  level: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  line: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  parent: Schema.NullOr(SectionId),
  /** One sentence from spec.json; null in the PRD, for a section the index does not hold, and when the trace has none. */
  summary: Schema.NullOr(Schema.String)
    .annotate({ default: null })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  title: Schema.String,
});
export type TraceSection = typeof TraceSection.Type;

const emptyArray = Effect.succeed([]);

/** A list item that carries an id, such as `prd.cli.lint` on a bullet. */
export const TraceItem = Schema.Struct({
  human: Schema.Boolean,
  id: SectionId,
  line: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  /** The item it is nested in, or else the heading. */
  parent: SectionId,
  /** The heading it sits under. */
  section: SectionId,
  /** The item's own text, without its `{#id}`. */
  text: Schema.String,
});
export type TraceItem = typeof TraceItem.Type;

/** A done-when statement in the PRD. */
export const TraceStatement = Schema.Struct({
  draft: Schema.Boolean,
  human: Schema.Boolean,
  id: StatementId,
  line: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  owner: PrdSectionId,
  provedBy: Schema.Array(TestId),
  /** Without `Draft:`, the human tag or the `{#id}`. */
  text: Schema.String,
});
export type TraceStatement = typeof TraceStatement.Type;

export const TraceDocument = Schema.Struct({
  /** Document order; empty in a trace written before items existed. */
  items: Schema.Array(TraceItem)
    .annotate({ default: [] })
    .pipe(Schema.withDecodingDefaultKey(emptyArray)),
  markdown: Schema.String,
  path: Schema.String,
  sections: Schema.Array(TraceSection),
  /** Document order; always empty for the spec. */
  statements: Schema.Array(TraceStatement)
    .annotate({ default: [] })
    .pipe(Schema.withDecodingDefaultKey(emptyArray)),
});
export type TraceDocument = typeof TraceDocument.Type;

export const TraceCommit = Schema.Struct({
  files: Schema.Array(Schema.String),
  parents: Schema.Array(Sha),
  sections: Schema.Array(Schema.Union([PrdSectionId, SpecSectionId])),
  session: Schema.NullOr(SessionId),
  sha: Sha,
  subject: Schema.String,
});
export type TraceCommit = typeof TraceCommit.Type;

/**
 * The places the trace goes: `local` is the person's own machine, where `GET /api/trace` and
 * `prd status --json --private` answer; `shared` is `prd status --json`, the demo trace and an
 * export; `public` is what a reader outside the team may see (see `spec.contract.usage-in-the-trace`).
 */
const Variants = VariantSchema.make({
  defaultVariant: "local",
  variants: ["local", "shared", "public"],
});

/** A field only the person's own machine has: account use, the allowance a session took and the fee behind an allocation. */
const localOnly = Variants.FieldOnly(["local"]);

const tokens = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** What one model did in a session: the token counts of its calls, which `null` when no call reported them. */
export const ModelUsage = Schema.Struct({
  cacheWrite: Schema.NullOr(tokens),
  cachedInput: tokens,
  input: tokens,
  model: Schema.String,
  output: tokens,
  reasoning: Schema.NullOr(Reasoning),
  reasoningTokens: Schema.NullOr(tokens),
});
export type ModelUsage = typeof ModelUsage.Type;

/** An API-equivalent estimate, never billed cost (see `spec.sessions.api-equivalent-cost`). */
export const UsageEstimate = Schema.Struct({
  assumptions: Schema.Array(Schema.String),
  coverage: Schema.Struct({ calls: tokens, priced: tokens }),
  excluded: Schema.Array(Schema.String),
  sources: Schema.Array(
    Schema.Struct({ effective: Schema.String, model: Schema.String, source: Schema.String }),
  ),
  usd: Schema.NullOr(Schema.Finite),
});
export type UsageEstimate = typeof UsageEstimate.Type;

/** Nothing is known of the cost: no call is counted, and none is priced. */
const unknownEstimate: typeof UsageEstimate.Encoded = {
  assumptions: [],
  coverage: { calls: 0, priced: 0 },
  excluded: [],
  sources: [],
  usd: null,
};

export const UsagePurpose = Schema.Literals(["attempt", "review", "conflict", "subagent"]);
export type UsagePurpose = typeof UsagePurpose.Type;

/** A distinct session of a task, counted once however many commits name it. */
export const SessionUsage = Schema.Struct({
  billed: Schema.NullOr(Schema.Finite),
  byModel: Schema.Array(ModelUsage),
  estimate: UsageEstimate,
  /** 1 for the task's own session; an explicit allocation otherwise. */
  purpose: UsagePurpose,
  session: SessionId,
  share: Schema.Finite,
});
export type SessionUsage = typeof SessionUsage.Type;

/** What a session took of one subscription allowance, in percentage points: only when it can be attributed. */
export const AllowanceShare = Schema.Struct({
  allowance: Schema.String,
  label: Schema.String,
  note: Schema.String,
  percent: Schema.NullOr(Schema.Finite),
  resetsAt: Schema.DateTimeUtcFromString,
});
export type AllowanceShare = typeof AllowanceShare.Type;

/** The part of a subscription fee allocated to a task; neither a provider charge nor allowance consumed. */
export const Allocation = Schema.Struct({
  currency: Schema.String,
  method: Schema.String,
  provisional: Schema.Boolean,
  usd: Schema.NullOr(Schema.Finite),
});
export type Allocation = typeof Allocation.Type;

/** The account's use of one allowance, from its latest snapshot: every device and product counts. */
export const AccountAllowance = Schema.Struct({
  allowance: Schema.String,
  label: Schema.String,
  observedAt: Schema.DateTimeUtcFromString,
  remainingPercent: Schema.Finite,
  resetsAt: Schema.DateTimeUtcFromString,
  usedPercent: Schema.Finite,
  windowMinutes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type AccountAllowance = typeof AccountAllowance.Type;

/** What a task cost: the sessions behind it, their estimate and the money providers billed. */
export const TaskUsageFields = Variants.Struct({
  /** Attributable consumption only. */
  allowance: localOnly(
    Schema.Array(AllowanceShare).pipe(Schema.withDecodingDefaultKey(emptyArray)),
  ),
  allocated: localOnly(
    Schema.NullOr(Allocation).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  ),
  /** The sum over sessions of share × estimate. */
  apiEstimate: UsageEstimate.pipe(Schema.withDecodingDefaultKey(Effect.succeed(unknownEstimate))),
  billed: Schema.Struct({
    unknownAttempts: tokens,
    usd: Schema.NullOr(Schema.Finite),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({ unknownAttempts: 0, usd: null }))),
  sessions: Schema.Array(SessionUsage).pipe(Schema.withDecodingDefaultKey(emptyArray)),
});

export const TaskUsage = Variants.extract(TaskUsageFields, "local");
export type TaskUsage = typeof TaskUsage.Type;
export const TaskUsageShared = Variants.extract(TaskUsageFields, "shared");
export const TaskUsagePublic = Variants.extract(TaskUsageFields, "public");

const noUsage = {
  apiEstimate: unknownEstimate,
  billed: { unknownAttempts: 0, usd: null },
  sessions: [],
};

/** A trace written before usage was carried decodes with none: no sessions and an unknown estimate. */
const usageIn = Variants.Field({
  local: TaskUsage.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({ ...noUsage, allowance: [], allocated: null })),
  ),
  public: TaskUsagePublic.pipe(Schema.withDecodingDefaultKey(Effect.succeed(noUsage))),
  shared: TaskUsageShared.pipe(Schema.withDecodingDefaultKey(Effect.succeed(noUsage))),
});

/** A manifest task as derived state: its status, gate and commits are computed, not snapshotted. */
const TraceTaskFields = Variants.Struct({
  ...ManifestTask.fields,
  attempts: Schema.Array(Attempt).pipe(Schema.withDecodingDefaultKey(emptyArray)),
  usageEvents: Schema.Array(UsageEvent).pipe(Schema.withDecodingDefaultKey(emptyArray)),
  /** It reached its attempt or cost limit without verifying. */
  terminal: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  usage: usageIn,
  commits: Schema.Array(TraceCommit),
  /** Its status and conflict events, in `EventOrder`. */
  events: Schema.Array(TaskEvent),
  gate: HumanGate,
  /** The statements the task is to prove; empty in a trace written before statements existed. */
  statements: Schema.Array(StatementId)
    .annotate({ default: [] })
    .pipe(Schema.withDecodingDefaultKey(emptyArray)),
  waiting: Schema.Boolean,
  /**
   * A pending task whose every needed task is `done` or `landed`, as the relation index says
   * (see `spec.status.answers-from-the-index`); false in a trace written before it was carried.
   */
  canStart: Schema.Boolean.annotate({ default: false }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
  /** The unfinished tasks it needs directly, in id order. */
  waitsOn: Schema.Array(TaskId)
    .annotate({ default: [] })
    .pipe(Schema.withDecodingDefaultKey(emptyArray)),
  /** The unfinished tasks that need it directly, in id order. */
  waitedOnBy: Schema.Array(TaskId)
    .annotate({ default: [] })
    .pipe(Schema.withDecodingDefaultKey(emptyArray)),
});

export const TraceTask = Variants.extract(TraceTaskFields, "local");
export type TraceTask = typeof TraceTask.Type;
export const TraceTaskShared = Variants.extract(TraceTaskFields, "shared");
export const TraceTaskPublic = Variants.extract(TraceTaskFields, "public");

export const TraceWarningKind = Schema.Literals([
  "past-limit",
  "illegal-transition",
  "interrupted-operation",
  "non-human-approval",
  "unknown-task",
  "missing-trailers",
  "landed-without-approval",
  "missing-session",
]);
export type TraceWarningKind = typeof TraceWarningKind.Type;

export const TraceWarning = Schema.Struct({
  kind: TraceWarningKind,
  message: Schema.String,
  sha: Schema.NullOr(Sha),
  taskId: Schema.NullOr(TaskId),
});
export type TraceWarning = typeof TraceWarning.Type;

/** A judgment with whether its input has changed since it was made. */
export const TraceJudgment = Judgment.pipe(Schema.fieldsAssign({ stale: Schema.Boolean }));
export type TraceJudgment = typeof TraceJudgment.Type;

/** A ready task and its highest score against a running task (see `spec.orchestrator-adapter.conflict-aware-running`). */
export const ScheduledTask = Schema.Struct({
  task: TaskId,
  /** 0 when it scores against no running task. */
  score: Schema.Finite,
  /** The running task it scores highest against, or null. */
  against: Schema.NullOr(TaskId),
  /** Whether `score` is at or above `conflicts.high`. */
  hold: Schema.Boolean,
});
export type ScheduledTask = typeof ScheduledTask.Type;

/** Lines `from` to `to` of the base version of `file` that both tasks of a notice change. */
export const NoticeLines = Schema.Struct({
  file: Schema.String,
  from: Schema.Int,
  to: Schema.Int,
});
export type NoticeLines = typeof NoticeLines.Type;

/** Two running tasks whose hunks change overlapping lines of the same files, and which lands first. */
export const Notice = Schema.Struct({
  tasks: Schema.Tuple([TaskId, TaskId]),
  files: Schema.Array(Schema.String),
  first: TaskId,
  lines: Schema.Array(NoticeLines),
});
export type Notice = typeof Notice.Type;

/**
 * Two stacks that score high against each other, by number: `first` lands before `second`. The
 * spec calls `second` `then`, a key no object may carry, since it would make the object thenable.
 */
export const LandingOrder = Schema.Struct({
  first: Schema.Int,
  second: Schema.Int,
  files: Schema.Array(Schema.String),
});
export type LandingOrder = typeof LandingOrder.Type;

/** What the orchestrator starts next, what to tell running agents and the order stacks land in. */
export const Schedule = Schema.Struct({
  ready: Schema.Array(ScheduledTask),
  notices: Schema.Array(Notice),
  landing: Schema.Array(LandingOrder),
});
export type Schedule = typeof Schedule.Type;

export const emptySchedule: Schedule = { landing: [], notices: [], ready: [] };

/**
 * The trace, declared once. `Trace`, the `local` variant, is what `GET /api/trace` and
 * `prd status --json --private` encode; `TraceShared` is what `prd status --json` and every export
 * encode, with no private field.
 */
export const TraceFields = Variants.Struct({
  /** Private: the account's use and what remains of each allowance. */
  account: localOnly(
    Schema.Array(AccountAllowance).pipe(Schema.withDecodingDefaultKey(emptyArray)),
  ),
  baseBranch: Schema.NonEmptyString,
  feature: Slug,
  judgments: Schema.Array(TraceJudgment),
  /** The notes in `cairn.db`, oldest first; empty in a trace written before notes existed. */
  notes: Schema.Array(Note)
    .annotate({ default: [] })
    .pipe(Schema.withDecodingDefaultKey(emptyArray)),
  prd: TraceDocument,
  /** Empty in a trace written before schedules existed. */
  schedule: Schedule.annotate({ default: emptySchedule }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(emptySchedule)),
  ),
  sections: Schema.Array(Schema.Struct({ id: SectionId, status: SectionStatus })),
  spec: TraceDocument,
  tasks: Variants.Field({
    local: Schema.Array(TraceTask),
    public: Schema.Array(TraceTaskPublic),
    shared: Schema.Array(TraceTaskShared),
  }),
  version: Schema.Literal(1),
  warnings: Schema.Array(TraceWarning),
});

export const Trace = Variants.extract(TraceFields, "local");
export type Trace = typeof Trace.Type;
export const TraceShared = Variants.extract(TraceFields, "shared");
export type TraceShared = typeof TraceShared.Type;
export const TracePublic = Variants.extract(TraceFields, "public");
export type TracePublic = typeof TracePublic.Type;

export const TraceJson = Schema.fromJsonString(Trace);
export const TraceSharedJson = Schema.fromJsonString(TraceShared);
