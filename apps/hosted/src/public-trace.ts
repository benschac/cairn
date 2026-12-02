import type { SharedTrace } from "@prddd/contract/hosted";
import { StatusEvent, HumanGate, Trace, TraceTask, type GateReason } from "@prddd/contract";
import { Array, Effect, Result, Schema, Struct } from "effect";

// What an anonymous reader of a public PRD may see of its plan (`spec.hosted-launch.visibility`).
// Each schema below is an allow-list: `publicTraceOf` encodes through them, and encoding drops every
// key a schema does not declare, so a field added to the trace later stays private until it is
// listed here. Code, agent transcripts and repository access are never part of a public PRD.

const task = TraceTask.fields;

/** The one gate reason that names no file: a `path:` reason would publish a path in the repository. */
const PublicGateReason = Schema.Literal("tag:human");
const isPublicGateReason = Schema.is(PublicGateReason);

/** A gate as a public reader sees it: whether it waits for a human, without its `path:` reasons. */
export const PublicGate = Schema.Struct({
  reasons: Schema.Array(PublicGateReason),
  required: HumanGate.fields.required,
});
export type PublicGate = typeof PublicGate.Type;

/** A task's event without its `detail`, and without its `actor`, which can name a person. */
export const PublicEvent = Schema.Struct({
  model: StatusEvent.fields.model,
  reasoning: StatusEvent.fields.reasoning,
  status: StatusEvent.fields.status,
  taskId: StatusEvent.fields.taskId,
  ts: StatusEvent.fields.ts,
});
export type PublicEvent = typeof PublicEvent.Type;

/** A status event. A conflict event names files and stays private. */
const isPublicEvent = Schema.is(PublicEvent);

/** An event as a local trace or an uploaded one holds it. */
type TracedEvent = (Trace | typeof SharedTrace.Type)["tasks"][number]["events"][number];

/** The status events of a task; its conflict events are left out. */
const publicEventsOf = (events: ReadonlyArray<TracedEvent>): ReadonlyArray<PublicEvent> =>
  Array.filterMap(events, (event) =>
    isPublicEvent(event) ? Result.succeed(event) : Result.failVoid,
  );

/**
 * A task with its status, model and reasoning, and its place in the stacks (`branch`, `parent`).
 * Its commits are only a count; its sessions, files, worktree and conflict events are left out.
 */
export const PublicTask = Schema.Struct({
  branch: task.branch,
  /** How many commits the task has; the commits themselves are not public. */
  commitCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  events: Schema.Array(PublicEvent),
  gate: PublicGate,
  humanGate: PublicGate,
  id: task.id,
  model: task.model,
  parent: task.parent,
  reasoning: task.reasoning,
  status: task.status,
  title: task.title,
});
export type PublicTask = typeof PublicTask.Type;

/** A plan's trace as anonymous readers of a public PRD get it: the spec and the tasks. */
export const PublicTrace = Schema.Struct({
  spec: Trace.fields.spec,
  tasks: Schema.Array(PublicTask),
});
export type PublicTrace = typeof PublicTrace.Type;

const publicGateOf = (gate: HumanGate): PublicGate => ({
  reasons: Array.filter(gate.reasons, (reason: GateReason) => isPublicGateReason(reason)),
  required: gate.required,
});

const encodePublicTrace = Schema.encodeEffect(PublicTrace);

/**
 * The public form of `trace`, encoded through `PublicTrace`, which leaves out every key it does not
 * declare. A trace that decoded as a `Trace` always encodes, so a failure here is a defect.
 */
export const publicTraceOf = (
  trace: Trace | typeof SharedTrace.Type,
): Effect.Effect<typeof PublicTrace.Encoded> =>
  encodePublicTrace(
    Struct.evolve(trace, {
      tasks: Array.map((traced) =>
        Struct.assign(traced, {
          commitCount: Array.length(traced.commits),
          events: publicEventsOf(traced.events),
          gate: publicGateOf(traced.gate),
          humanGate: publicGateOf(traced.humanGate),
        }),
      ),
    }),
  ).pipe(Effect.orDie);
