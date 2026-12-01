import { Array, Effect, Option, Schema, SchemaGetter } from "effect";
import { VariantSchema } from "effect/schema";

import { Reasoning } from "./reasoning.ts";
import { KEBAB, PrdSectionId, SpecSectionId, TaskId } from "./ids.ts";
import { Sha256Hex } from "./judgments.ts";
import { SessionId, Sha } from "./trailers.ts";

export const TaskStatus = Schema.Literals([
  "pending",
  "running",
  "blocked_on_human",
  "failed",
  "done",
  "landed",
]);
export type TaskStatus = typeof TaskStatus.Type;

/** A section's rolled-up status: a task status, or one only a section can have. */
export const SectionStatus = Schema.Literals([
  "deferred",
  "context",
  "unmapped",
  "blocked_on_human",
  "failed",
  "running",
  "landed",
  "done",
  "pending",
  "in_progress",
]);
export type SectionStatus = typeof SectionStatus.Type;

/** A lowercase kebab-case name, such as `cairn-mvp`. */
export const Slug = Schema.String.check(Schema.isPattern(new RegExp(`^${KEBAB}$`, "u"))).pipe(
  Schema.brand("Slug"),
);
export type Slug = typeof Slug.Type;

export { Reasoning } from "./reasoning.ts";

/** Why a task needs a human: a `human` tag, or a path glob it touches. */
export const GateReason = Schema.Union([
  Schema.Literal("tag:human"),
  Schema.TemplateLiteral(["path:", Schema.String]),
]);
export type GateReason = typeof GateReason.Type;

/** Whether a task waits for a human before it lands, and why. */
export const HumanGate = Schema.Struct({
  required: Schema.Boolean,
  reasons: Schema.Array(GateReason),
});
export type HumanGate = typeof HumanGate.Type;

const BRANCH = new RegExp(String.raw`^${KEBAB}/\d{2,}-${KEBAB}$`, "u");

export const OrderedAfter = Schema.Struct({ reason: Schema.String, task: TaskId });
export type OrderedAfter = typeof OrderedAfter.Type;

const OrderedAfters = Schema.Array(OrderedAfter).annotate({ default: [] });

/**
 * The places a task goes. `draft` is a task as the planner proposes it
 * (`spec.planning.planner-service`): only what the model decides. `manifest`, the default, is a task
 * in `manifest.json`, with what `stackOf` and the runs add.
 */
const Task = VariantSchema.make({ defaultVariant: "manifest", variants: ["draft", "manifest"] });

/** A field the model never writes. IDs, branches, parents, worktrees, gates, order and status come from `stackOf`; commits and sessions from the runs. */
const byCairn = Task.FieldOnly(["manifest"]);

const TaskFields = Task.Struct({
  id: byCairn(TaskId),
  title: Schema.NonEmptyString.annotate({
    description: "A short imperative title, unique among the tasks in this plan.",
  }),
  prdSections: Schema.NonEmptyArray(PrdSectionId),
  specSections: Schema.NonEmptyArray(SpecSectionId),
  files: Schema.Array(Schema.String).annotate({
    description: "The files the task creates or changes.",
  }),
  branch: byCairn(Schema.String.check(Schema.isPattern(BRANCH))),
  parent: byCairn(Schema.NullOr(TaskId)),
  /** A draft names the drafts it needs by title, which code resolves to IDs; a title is unique among one reply's drafts. */
  dependsOn: Task.Field({
    draft: Schema.Array(Schema.NonEmptyString).annotate({
      description:
        "The exact titles of the other tasks in this plan, or the IDs of tasks already planned, that must land first.",
    }),
    manifest: Schema.Array(TaskId),
  }),
  worktree: byCairn(Schema.NullOr(Schema.String)),
  model: Task.Field({
    draft: Schema.NonEmptyString.annotate({
      description: "A proposed model for the task, named as in the config's model table.",
    }),
    manifest: Schema.NonEmptyString,
  }),
  reasoning: Reasoning,
  humanGate: byCairn(HumanGate),
  status: byCairn(TaskStatus),
  commits: byCairn(Schema.Array(Sha)),
  sessions: byCairn(Schema.Array(SessionId)),
  category: Task.Field({
    draft: Schema.NonEmptyString.annotate({
      description:
        "The name of one of the categories the prompt lists, for the kind of work the task is.",
    }),
    manifest: Schema.optionalKey(Schema.NonEmptyString),
  }),
  /** A conflict ordering, not a dependency: this task is built after `task` for the `reason`. */
  orderedAfter: byCairn(
    Schema.optionalKey(Schema.toEncoded(OrderedAfters)).pipe(
      Schema.decodeTo(OrderedAfters, {
        decode: SchemaGetter.withDefault<typeof OrderedAfters.Encoded>(Effect.succeed([])),
        // Left out when empty, so writing a manifest again leaves a task without one as it was.
        encode: SchemaGetter.transformOptional(Option.filter(Array.isReadonlyArrayNonEmpty)),
      }),
    ),
  ),
});

export const ManifestTask = Task.extract(TaskFields, "manifest");
export type ManifestTask = typeof ManifestTask.Type;

/**
 * One task as the planner proposes it. It holds only what the model decides; the rest comes later,
 * from `stackOf`.
 */
export const TaskDraft = Task.extract(TaskFields, "draft");
export type TaskDraft = typeof TaskDraft.Type;

/** The PRD a plan was made from (`spec.hosted-launch.plan-source`): the SHA-256 of `prd.md`'s bytes when `prd plan` ran. */
export const PlanSource = Schema.Struct({ prd: Sha256Hex });
export type PlanSource = typeof PlanSource.Type;

export const Manifest = Schema.Struct({
  version: Schema.Literal(1),
  feature: Slug,
  baseBranch: Schema.NonEmptyString,
  /** Absent in a manifest planned before the hash was recorded. */
  source: Schema.optionalKey(PlanSource),
  tasks: Schema.NonEmptyArray(ManifestTask),
});
export type Manifest = typeof Manifest.Type;
