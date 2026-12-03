import { Schema } from "effect";
import type { NonEmptyReadonlyArray } from "effect/Array";

import { PrdSectionId, SectionId, Slug, SpecSectionId, StatementId, TaskId } from "./ids.ts";
import { GateReason } from "./manifest.ts";
import { PlannerProvider } from "./config.ts";
import { NoteKind } from "./note.ts";
import { NoteId } from "./link.ts";
import { Sha, SessionId } from "./trailers.ts";
import { StatsReport } from "./stats.ts";
import { Judgment, Sha256Hex } from "./judgments.ts";
import { TraceShared } from "./trace.ts";

/** The rules `lint` checks (see `spec.lint`). */
export const LintRule = Schema.Literals([
  "unknown-section",
  "unmapped-section",
  "unmapped-item",
  "missing-id",
  "duplicate-id",
  "wrong-prefix",
  "bad-parent",
  "need-cycle",
  "parent-mismatch",
  "bad-ordering",
  "worktree-clash",
  "gate-mismatch",
  "index-drift",
  "statement-owner",
  "draft-statement",
  "unproved-statement",
  "task-without-statement",
  "no-commits-landed",
  "bad-diagram",
  "diagram-drift",
  "unclosed-fence",
  "stale-section",
  "stale-task",
  "unknown-category",
  "missing-category",
]);
export type LintRule = typeof LintRule.Type;

/** What `init` did to one of the files that teach a repo's agents to use prddd. */
export const AgentFileChange = Schema.Struct({
  path: Schema.String,
  change: Schema.Literals(["created", "updated", "unchanged"]),
});
export type AgentFileChange = typeof AgentFileChange.Type;

export const Severity = Schema.Literals(["error", "warning"]);
export type Severity = typeof Severity.Type;

/** The file a finding is in, relative to `.cairn/`. */
export const LintFile = Schema.Literals(["prd.md", "spec.md", "manifest.json", "spec.json"]);
export type LintFile = typeof LintFile.Type;

/**
 * One thing `lint` found. `line` is 1-based; a finding about a task in `manifest.json` has none,
 * since `lint` reads the decoded manifest, and its message names the task.
 */
export const Finding = Schema.Struct({
  file: LintFile,
  line: Schema.OptionFromNullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  message: Schema.String,
  rule: LintRule,
  severity: Severity,
});
export type Finding = typeof Finding.Type;

export const OperationEffect = Schema.Literals([
  "read",
  "local-write",
  "model-cost",
  "external-write",
]);
export type OperationEffect = typeof OperationEffect.Type;

export interface Operation<I extends Schema.Top = Schema.Top, O extends Schema.Top = Schema.Top> {
  readonly name: Slug;
  readonly command: string;
  readonly description: string;
  readonly input: I;
  readonly output: O;
  readonly effects: NonEmptyReadonlyArray<OperationEffect>;
  readonly longRunning: boolean;
}

export const OperationError = Schema.Struct({
  code: Schema.NonEmptyString,
  message: Schema.String,
  hint: Schema.String,
  field: Schema.NullOr(Schema.String),
  changed: Schema.Array(Schema.String),
});
export type OperationError = typeof OperationError.Type;

/** Command errors supply actionable details to both the CLI and MCP adapters. */
export interface Operational {
  readonly message: string;
  readonly operationError: () => Pick<OperationError, "code" | "hint" | "field"> &
    Partial<Pick<OperationError, "changed">>;
}

export const humanOnly = ["approve", "label"] as const;

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Empty = Schema.Record(Schema.String, Schema.Never);
const operationName = Schema.decodeSync(Slug);

export const DecisionId = Schema.String.check(Schema.isPattern(/^d_[a-z0-9]{6,}$/u)).pipe(
  Schema.brand("DecisionId"),
);
export type DecisionId = typeof DecisionId.Type;
export const PlanInput = Schema.Struct({
  part: Schema.Array(PrdSectionId),
  stopAfter: Schema.NullOr(Schema.Literal("spec")),
  dryRun: Schema.Boolean,
  respec: Schema.Boolean,
  source: Schema.NullOr(Schema.Literals(["cli", "api"])),
  provider: Schema.NullOr(PlannerProvider),
  model: Schema.NullOr(Schema.String),
});
export type PlanInput = typeof PlanInput.Type;
export const StatementAnswer = Schema.Union([
  Schema.Literals(["accept", "delete", "skip"]),
  Schema.Struct({ rewrite: Schema.NonEmptyString }),
]);
export const ContinueInput = Schema.Struct({
  decision: DecisionId,
  answer: Schema.NullOr(Schema.Literals(["yes", "no"])),
  answers: Schema.Record(StatementId, StatementAnswer),
});
export type ContinueInput = typeof ContinueInput.Type;
export const PlanReview = Schema.Union([
  Schema.Struct({
    checkpoint: Schema.Literal("statements"),
    drafts: Schema.Array(
      Schema.Struct({ id: StatementId, section: Schema.String, text: Schema.String }),
    ),
  }),
  Schema.Struct({
    checkpoint: Schema.Literal("spec"),
    sections: Schema.Array(
      Schema.Struct({
        id: SpecSectionId,
        line: Schema.Int,
        implements: Schema.Array(PrdSectionId),
      }),
    ),
  }),
  Schema.Struct({
    checkpoint: Schema.Literal("tasks"),
    stack: Schema.String,
    judged: Schema.Array(Schema.String),
    lint: Schema.Array(Finding),
    new: Schema.Array(TaskId),
  }),
]);
export type PlanReview = typeof PlanReview.Type;
export const PlanResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("needs-decision"),
    decision: DecisionId,
    checkpoint: Schema.Literals(["statements", "spec", "tasks"]),
    revision: Sha256Hex,
    review: PlanReview,
    continueWith: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("done"),
    wrote: Schema.Array(Schema.String),
    warnings: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("stopped"),
    wrote: Schema.Array(Schema.String),
    message: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("dry-run"),
    totals: Schema.String,
    sections: Schema.Array(SpecSectionId),
    tasks: Schema.Array(TaskId),
  }),
]);
export type PlanResult = typeof PlanResult.Type;

/** Ordered viewer arguments before they are resolved against the repository. */
export const LinkArg = Schema.Union([
  Schema.Struct({ section: Schema.Union([PrdSectionId, SpecSectionId]) }),
  Schema.Struct({
    passage: Schema.Struct({
      section: Schema.Union([PrdSectionId, SpecSectionId]),
      text: Schema.String,
    }),
  }),
  Schema.Struct({ task: TaskId }),
  Schema.Struct({ commit: Sha }),
  Schema.Struct({ file: Schema.String }),
  Schema.Struct({
    lines: Schema.Struct({ start: Schema.Int, end: Schema.Int, old: Schema.Boolean }),
  }),
  Schema.Struct({ stack: TaskId }),
  Schema.Struct({ segment: TaskId }),
  Schema.Struct({ turn: Schema.String }),
  Schema.Struct({ note: NoteId }),
]);
export type LinkArg = typeof LinkArg.Type;
/** The 1-based lines of a spec section in `spec.md`, both included. */
export const BriefRange = Schema.Struct({
  end: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  start: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type BriefRange = typeof BriefRange.Type;

/** A spec section a task builds, and where to read it. */
export const BriefSpecSection = Schema.Struct({
  id: SpecSectionId,
  /** The spec's path in the repo, from the trace. */
  path: Schema.String,
  /** `null` when `spec.md` has no heading with this ID. */
  range: Schema.NullOr(BriefRange),
});
export type BriefSpecSection = typeof BriefSpecSection.Type;

/**
 * What a brief says about one task: each field of its part (see `spec.cli.prd-brief`). `prd brief
 * --json` prints these, and the markdown writes the same fields.
 */
export const BriefTask = Schema.Struct({
  /** The task's branch. */
  branch: Schema.String,
  /** The text under `Done when`: the statements, or the sentence that none names this task. */
  doneWhen: Schema.String,
  files: Schema.Array(Schema.String),
  id: TaskId,
  model: Schema.String,
  /** The parent task's branch, or the base branch for a task with no parent. */
  onBranch: Schema.String,
  reasoning: Schema.String,
  specSections: Schema.Array(BriefSpecSection),
  title: Schema.String,
  /** `Cairn-Task` and one `Cairn-Section` per spec section: the lines to end every commit with. */
  trailers: Schema.Array(Schema.String),
  /** `base` and the link path of the task. */
  viewer: Schema.String,
  /** Tasks on other stacks that this one needs and that have not landed, in `TaskIdOrder`. */
  waitsFor: Schema.Array(TaskId),
});
export type BriefTask = typeof BriefTask.Type;

export const operations = {
  judge: {
    name: operationName("judge"),
    command: "prd judge",
    description: "Judge the current PRD, spec and tasks",
    effects: ["local-write", "model-cost"],
    longRunning: true,
    input: Schema.Struct({ fresh: Schema.Boolean, strict: Schema.Boolean }),
    output: Schema.Struct({ judgments: Schema.Array(Judgment), flags: Count }),
  },
  stats: {
    name: operationName("stats"),
    command: "prd stats --json",
    description: "Read verified task outcomes and routing decisions",
    effects: ["read"],
    longRunning: false,
    input: Schema.Struct({
      category: Schema.NullOr(Schema.String),
      since: Schema.NullOr(Schema.String),
    }),
    output: StatsReport,
  },
  link: {
    name: operationName("link"),
    command: "prd link",
    description: "Resolve an ordered viewer link in this repository",
    effects: ["read"],
    longRunning: false,
    input: Schema.Struct({ steps: Schema.Array(LinkArg), base: Schema.NullOr(Schema.String) }),
    output: Schema.Struct({ path: Schema.String, url: Schema.String }),
  },
  "note-add": {
    name: operationName("note-add"),
    command: "prd note add",
    description: "Store an anchored note or review finding and label it if a judge is configured",
    effects: ["local-write", "model-cost"],
    longRunning: false,
    input: Schema.Struct({
      kind: NoteKind,
      author: Schema.NonEmptyString,
      session: Schema.NullOr(SessionId),
      body: Schema.String,
      anchor: Schema.Array(LinkArg),
    }),
    output: Schema.Struct({ id: NoteId, link: Schema.String }),
  },
  "note-resolve": {
    name: operationName("note-resolve"),
    command: "prd note resolve",
    description: "Mark an existing note resolved",
    effects: ["local-write"],
    longRunning: false,
    input: Schema.Struct({ id: NoteId }),
    output: Schema.Struct({ id: NoteId }),
  },
  "serve-start": {
    name: operationName("serve-start"),
    command: "prd serve",
    description: "Start the repository viewer and return its address",
    effects: ["read"],
    longRunning: false,
    input: Empty,
    output: Schema.Struct({ url: Schema.String, alreadyRunning: Schema.Boolean }),
  },
  "serve-stop": {
    name: operationName("serve-stop"),
    command: "prd serve",
    description: "Stop the viewer started by this MCP process",
    effects: ["read"],
    longRunning: false,
    input: Empty,
    output: Schema.Struct({ stopped: Schema.Boolean }),
  },
  plan: {
    name: operationName("plan"),
    command: "prd plan",
    description: "Prepare a plan and return its next review decision",
    input: PlanInput,
    output: PlanResult,
    effects: ["local-write", "model-cost"],
    longRunning: true,
  },
  "plan-continue": {
    name: operationName("plan-continue"),
    command: "prd plan --continue",
    description: "Apply the answer to a pending planning decision",
    input: ContinueInput,
    output: PlanResult,
    effects: ["local-write", "model-cost"],
    longRunning: true,
  },
  "plan-accept": {
    name: operationName("plan-accept"),
    command: "prd plan --accept",
    description: "Accept a spec section’s current PRD inputs",
    input: Schema.Struct({ section: SpecSectionId }),
    output: Schema.Struct({ wrote: Schema.Array(Schema.String) }),
    effects: ["local-write"],
    longRunning: false,
  },
  init: {
    name: operationName("init"),
    command: "prd init",
    description:
      "Initialize the shared repository workspace, and write the cairn skill and the AGENTS.md block into the repository",
    effects: ["local-write"],
    longRunning: false,
    input: Schema.Struct({ agentFiles: Schema.Boolean }),
    output: Schema.Struct({
      created: Schema.Array(Schema.String),
      agentFiles: Schema.Array(AgentFileChange),
    }),
  },
  ids: {
    name: operationName("ids"),
    command: "prd ids",
    description: "Check or assign stable document section IDs",
    effects: ["local-write"],
    longRunning: false,
    input: Schema.Struct({ check: Schema.Boolean }),
    output: Schema.Struct({
      added: Schema.Array(
        Schema.Struct({
          file: Schema.String,
          id: Schema.Union([SectionId, StatementId]),
          line: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
        }),
      ),
      missing: Count,
    }),
  },
  lint: {
    name: operationName("lint"),
    command: "prd lint",
    description: "Check the plan and return its findings",
    effects: ["read"],
    longRunning: false,
    input: Empty,
    output: Schema.Struct({ findings: Schema.Array(Finding), errors: Count, warnings: Count }),
  },
  brief: {
    name: operationName("brief"),
    command: "prd brief",
    description: "Print the brief an agent starts the named tasks from",
    effects: ["read"],
    longRunning: false,
    input: Schema.Struct({
      tasks: Schema.NonEmptyArray(TaskId),
      base: Schema.NullOr(Schema.String),
    }),
    output: Schema.Struct({
      tasks: Schema.Array(BriefTask),
      steps: Schema.NullOr(Schema.String),
      markdown: Schema.String,
    }),
  },
  status: {
    name: operationName("status"),
    command: "prd status",
    description: "Read task status and outstanding human gates",
    effects: ["read"],
    longRunning: false,
    input: Schema.Struct({ task: Schema.NullOr(TaskId) }),
    output: Schema.Struct({
      // Without the private fields: an agent reads this, and `prd status --private` is the person's own.
      trace: TraceShared,
      needsHuman: Schema.Array(
        Schema.Struct({ task: TaskId, reasons: Schema.Array(GateReason), action: Schema.String }),
      ),
    }),
  },
} as const satisfies Readonly<Record<string, Operation>>;
