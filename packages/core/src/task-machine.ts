import { TaskEvents, TaskId } from "@prddd/contract";
import type { Actor, StatusEvent, TaskEventType, TaskStatus } from "@prddd/contract";
import { setupEffect } from "@xstate/effect";
import { Match, Option, Schema, String, pipe } from "effect";
import { transition } from "xstate";
import type { SnapshotFrom } from "xstate";

/**
 * What the machine runs on: the task, known by its ID, and its effective gate. The gate is the
 * task's own `humanGate.required` or a path or tag the config adds, so the caller works it
 * out (see spec.gates.detection) and the machine only obeys it. A manifest task is a task here,
 * and so is the ID alone, which is all the attempt fold over a task's events has.
 */
export const TaskInput = Schema.Struct({
  gated: Schema.Boolean,
  task: Schema.Struct({ id: Schema.toType(TaskId) }),
});
export type TaskInput = typeof TaskInput.Type;

export const taskMachine = setupEffect({
  schemas: {
    context: TaskInput,
    events: TaskEvents,
    input: TaskInput,
  },
}).createMachine({
  context: ({ input }) => input,
  id: "task",
  initial: "pending",
  states: {
    blocked_on_human: {
      on: { approve: { target: "done" }, land: { target: "landed" } },
    },
    done: {
      on: { land: { target: "landed" } },
    },
    failed: {
      on: { land: { target: "landed" }, start: { target: "running" } },
    },
    landed: { type: "final" },
    pending: {
      on: { land: { target: "landed" }, start: { target: "running" } },
    },
    running: {
      on: {
        fail: { target: "failed" },
        finish: ({ context }) => ({
          target: context.gated ? "blocked_on_human" : "done",
        }),
        land: { target: "landed" },
      },
    },
  },
});

export type TaskSnapshot = SnapshotFrom<typeof taskMachine>;

export const statusOf = (snapshot: TaskSnapshot): TaskStatus => snapshot.value;

export const isHuman = (actor: Actor): boolean => String.startsWith("human:")(actor);

/**
 * The machine event an event line sends, from the status the task is in. `done` approves only a
 * task in `blocked_on_human` and only from a human; otherwise it is a `finish`, which the
 * machine turns into `blocked_on_human` for a gated task. A `pending` line sends nothing. No line
 * sends `land`: only the base branch reaching one of the task's commits does (`landOn` in derive).
 */
const machineEventOf = (event: StatusEvent, current: TaskStatus): Option.Option<TaskEventType> =>
  Match.value(event.status).pipe(
    Match.when("pending", () => Option.none()),
    Match.when("running", () => Option.some("start" as const)),
    Match.when("done", () =>
      Option.some(
        current === "blocked_on_human" && isHuman(event.actor)
          ? ("approve" as const)
          : ("finish" as const),
      ),
    ),
    Match.when("blocked_on_human", () => Option.some("finish" as const)),
    Match.when("failed", () => Option.some("fail" as const)),
    Match.exhaustive,
  );

/**
 * The snapshot one status event moves the task to (see spec.status.derivation), or none when the
 * machine ignores it and the status stays where it was. Derivation and the attempt fold both step
 * through this, so they agree on every transition.
 */
export const stepOf = (snapshot: TaskSnapshot, event: StatusEvent): Option.Option<TaskSnapshot> =>
  pipe(
    machineEventOf(event, statusOf(snapshot)),
    Option.map((type) => transition(taskMachine, snapshot, { type })[0]),
    Option.filter((next) => statusOf(next) !== statusOf(snapshot)),
  );
