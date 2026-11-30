import { Schema } from "effect";
import type { NonEmptyReadonlyArray } from "effect/Array";

import { SectionId, StatementId, TaskId } from "./ids.ts";
import { GateReason, Slug } from "./manifest.ts";
import { Trace } from "./trace.ts";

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
  readonly operationError: () => Pick<OperationError, "code" | "hint" | "field">;
}

export const humanOnly = ["approve"] as const;

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Empty = Schema.Record(Schema.String, Schema.Never);
const operationName = Schema.decodeSync(Slug);

export const operations = {
  init: {
    name: operationName("init"),
    command: "prd init",
    description: "Initialize the shared repository workspace",
    effects: ["local-write"],
    longRunning: false,
    input: Empty,
    output: Schema.Struct({ created: Schema.Array(Schema.String) }),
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
  status: {
    name: operationName("status"),
    command: "prd status",
    description: "Read task status and outstanding human gates",
    effects: ["read"],
    longRunning: false,
    input: Schema.Struct({ task: Schema.NullOr(TaskId) }),
    output: Schema.Struct({
      trace: Trace,
      needsHuman: Schema.Array(
        Schema.Struct({ task: TaskId, reasons: Schema.Array(GateReason), action: Schema.String }),
      ),
    }),
  },
} as const satisfies Readonly<Record<string, Operation>>;
