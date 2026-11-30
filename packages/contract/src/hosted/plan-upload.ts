import { Effect, Schema, Struct } from "effect";
import { Sha256Hex } from "../judgments.ts";
import { StatusEvent } from "../events.ts";
import { Note } from "../note.ts";
import { Trace, TraceJudgment, TraceTask } from "../trace.ts";
import { PlanRecord } from "./plan.ts";

// Only these task and top-level fields can cross a machine's sharing boundary. In particular,
// recording a new usage, allowance or account field in a local trace cannot add it to an upload.
const fields = TraceTask.fields;
const task = Schema.Struct({
  branch: fields.branch,
  category: fields.category,
  dependsOn: fields.dependsOn,
  files: fields.files,
  humanGate: fields.humanGate,
  id: fields.id,
  model: fields.model,
  orderedAfter: fields.orderedAfter,
  parent: fields.parent,
  prdSections: fields.prdSections,
  reasoning: fields.reasoning,
  sessions: fields.sessions,
  specSections: fields.specSections,
  status: fields.status,
  title: fields.title,
  worktree: fields.worktree,
  commits: fields.commits,
  events: Schema.Array(
    Schema.Struct(
      Struct.pick(StatusEvent.fields, [
        "actor",
        "detail",
        "model",
        "reasoning",
        "status",
        "taskId",
        "ts",
        "v",
      ]),
    ),
  ),
  gate: fields.gate,
  statements: fields.statements,
  waiting: fields.waiting,
  canStart: fields.canStart,
  waitsOn: fields.waitsOn,
  waitedOnBy: fields.waitedOnBy,
});
const f = Trace.fields;
export const SharedTrace = Schema.Struct({
  baseBranch: f.baseBranch,
  feature: f.feature,
  judgments: Schema.Array(
    Schema.Struct(
      Struct.pick(TraceJudgment.fields, [
        "action",
        "answer",
        "at",
        "inputHash",
        "message",
        "question",
        "round",
        "target",
        "verdict",
        "stale",
      ]),
    ),
  ),
  notes: Schema.Array(
    Schema.Struct(
      Struct.pick(Note.fields, [
        "anchor",
        "at",
        "author",
        "body",
        "id",
        "kind",
        "label",
        "resolvedAt",
        "session",
        "status",
        "task",
      ]),
    ),
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  prd: f.prd,
  sections: f.sections,
  spec: f.spec,
  tasks: Schema.Array(task),
  version: f.version,
  warnings: f.warnings,
});
export const PlanUpload = Schema.Struct({
  snapshot: SharedTrace,
  manifestHash: Sha256Hex,
  source: Schema.NullOr(Schema.Struct({ prd: Sha256Hex })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  clientId: Schema.NonEmptyString,
});
export type PlanUpload = typeof PlanUpload.Type;
export const StoredPlan = Schema.Struct({
  record: PlanRecord,
  snapshot: SharedTrace,
  hash: Sha256Hex,
});
