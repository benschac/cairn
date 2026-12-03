import { PrdSectionId, SectionId, TaskId } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { assertTestCoverage, mergeEventGenerators, pick, propertyTest } from "@xstate/test";
import type { TestSut, TestSutSession } from "@xstate/test";
import { eventsFromSchemas } from "@xstate/test/effect-schema";
import { Array, Context, Effect, Match, Option, Ref, Schema, Scope } from "effect";
import * as fc from "fast-check";
import { setup } from "xstate";
import type { EventFrom, SnapshotFrom } from "xstate";

import { demoTrace } from "../src/demo.ts";
import { Message } from "../src/message.ts";
import type { Model as ViewerModel } from "../src/model.ts";
import { update } from "../src/update.ts";
import { loaded } from "./fixtures.ts";

/**
 * The model of the detail panel's trail and the PRD pin, written from spec.viewer.detail-panel and
 * spec.viewer.reader and not from the viewer's code. The panel is `closed` with an empty trail and
 * `open` with a trail of one step or more. The context is the trail, as each node's kind and ID,
 * and the pinned PRD section.
 */
const std = Schema.toStandardSchemaV1;

const Step = Schema.Struct({ id: Schema.String, kind: Schema.Literals(["section", "task"]) });
type Step = typeof Step.Type;

const Facts = Schema.Struct({
  pinned: Schema.Option(Schema.String),
  trail: Schema.Array(Step),
});
type Facts = typeof Facts.Type;

const stepKey = ({ id, kind }: Step) => `${kind}:${id}`;

/** The facts with this trail, in the state the trail's length gives. */
const trailed = (context: Facts, trail: ReadonlyArray<Step>) => ({
  context: { pinned: context.pinned, trail },
  target: Array.isReadonlyArrayNonEmpty(trail) ? "open" : "closed",
});

/** A status line pins its section, or unpins it when it is the pinned one. */
const pinToggled = ({ context, event }: { context: Facts; event: { readonly id: string } }) => ({
  context: {
    pinned: Option.contains(context.pinned, event.id)
      ? Option.none<string>()
      : Option.some(event.id),
    trail: context.trail,
  },
});

/** A click on a task starts a trail of one, from either state. */
const clickedTask = ({ context, event }: { context: Facts; event: { readonly id: string } }) =>
  trailed(context, [{ id: event.id, kind: "task" }]);

const readerModel = setup({
  schemas: {
    context: std(Facts),
    events: {
      clickedClose: std(Schema.Struct({})),
      clickedStatusLine: std(Schema.Struct({ id: Schema.String })),
      clickedStep: std(Schema.Struct({ index: Schema.Int })),
      clickedTask: std(Schema.Struct({ id: Schema.String })),
      openedInside: std(Schema.Struct({ step: Step })),
      pressedEscape: std(Schema.Struct({})),
    },
  },
}).createMachine({
  context: { pinned: Option.none(), trail: [] },
  id: "reader",
  initial: "closed",
  states: {
    closed: {
      on: {
        clickedClose: ({ context }) => trailed(context, []),
        clickedStatusLine: pinToggled,
        clickedTask,
        // With no panel open, Escape unpins.
        pressedEscape: ({ context }) => ({
          context: { pinned: Option.none<string>(), trail: context.trail },
        }),
      },
    },
    open: {
      on: {
        clickedClose: ({ context }) => trailed(context, []),
        clickedStatusLine: pinToggled,
        // The trail is cut back to the step, which stays.
        clickedStep: ({ context, event }) =>
          trailed(context, Array.take(context.trail, event.index + 1)),
        clickedTask,
        openedInside: ({ context, event }) =>
          trailed(context, Array.append(context.trail, event.step)),
        // Escape goes back one step, and from a trail of one closes the panel. The pin stays.
        pressedEscape: ({ context }) => trailed(context, Array.dropRight(context.trail, 1)),
      },
    },
  },
});

type Machine = typeof readerModel;
type ModelEvent = EventFrom<Machine>;

/** What a read compares: the state, the trail as node keys and the pinned PRD section. */
interface Seen {
  readonly pinned: string | null;
  readonly state: string;
  readonly trail: ReadonlyArray<string>;
}

const projectModel = (snapshot: SnapshotFrom<Machine>): Seen => ({
  pinned: Option.getOrNull(snapshot.context.pinned),
  state: snapshot.value,
  trail: Array.map(snapshot.context.trail, stepKey),
});

/** The Message the click or the key sends for a model event. */
const sent = Match.type<ModelEvent>().pipe(
  Match.discriminator("type")("clickedClose", () => Message.ClickedCloseDetail()),
  Match.discriminator("type")("clickedStatusLine", ({ id }) =>
    Message.ClickedStatusLine({ id: PrdSectionId.make(id) }),
  ),
  Match.discriminator("type")("clickedStep", ({ index }) => Message.ClickedTrailStep({ index })),
  Match.discriminator("type")("clickedTask", ({ id }) =>
    Message.ClickedTask({ id: TaskId.make(id) }),
  ),
  Match.discriminator("type")("openedInside", ({ step }) =>
    Message.ClickedDetailNode({
      node:
        step.kind === "task"
          ? { id: TaskId.make(step.id), kind: "task" }
          : { id: SectionId.make(step.id), kind: "section" },
    }),
  ),
  Match.discriminator("type")("pressedEscape", () => Message.PressedEscape()),
  Match.exhaustive,
);

/** The viewer's model as a person sees it: what the model's context holds. */
const readOf = (model: ViewerModel): Seen => ({
  pinned: Option.getOrNull(model.reader.maybePinned),
  state: Array.isReadonlyArrayEmpty(model.detail) ? "closed" : "open",
  trail: Array.map(model.detail, ({ id, kind }) => `${kind}:${id}`),
});

const makeSession = Effect.gen(function* () {
  // The viewer's update from init, on the demo trace with the reader open. Commands are dropped.
  const current = yield* Ref.make(loaded);
  return {
    read: () => Effect.runSync(Ref.get(current).pipe(Effect.map(readOf))),
    send: (event) =>
      Effect.runSync(Ref.update(current, (model) => update(model, sent(event)).model)),
  } satisfies TestSutSession<SnapshotFrom<Machine>, ModelEvent>;
});

/**
 * The test's services, for the effects `@xstate/test` runs outside the test's fiber. `Effect.context`
 * captures the whole context, and `it.effect` runs the test in a `Scope`, so it is left behind: an effect run later
 * acquires in a scope of its own and never in the test's (see the Effect checklist, "Resources and scopes").
 */
const callerContext = Effect.context().pipe(Effect.map(Context.omit(Scope.Scope)));

const sutIn = (services: Context.Context<never>) => {
  const sut: TestSut<SnapshotFrom<Machine>, ModelEvent> = {
    create: () => Effect.runPromiseWith(services)(makeSession),
    projectModel,
  };
  return sut;
};

// Payloads come from the demo trace's IDs.
const taskIds = Array.map(demoTrace.tasks, (task) => task.id);
const specIds = Array.map(demoTrace.spec.sections, (section) => section.id);
const prdIds = Array.map(demoTrace.prd.sections, (section) => section.id);

const taskStep = fc.constantFrom(...taskIds).map((id): Step => ({ id, kind: "task" }));
const specStep = fc.constantFrom(...specIds).map((id): Step => ({ id, kind: "section" }));

const open = ({ snapshot }: { readonly snapshot: SnapshotFrom<Machine> }) =>
  snapshot.matches("open");

// A step index comes from the trail the snapshot holds, so it is always one the trail has.
const events = mergeEventGenerators(eventsFromSchemas(readerModel), {
  // The pinned section is offered as often as all the others together, so a click can unpin.
  clickedStatusLine: pick(
    (snapshot: SnapshotFrom<Machine>) =>
      Option.match(snapshot.context.pinned, {
        onNone: () => prdIds,
        onSome: (pin) => Array.appendAll(prdIds, Array.replicate(pin, Array.length(prdIds))),
      }),
    (id) => ({ id }),
  ),
  clickedStep: pick(
    (snapshot: SnapshotFrom<Machine>) => Array.map(snapshot.context.trail, (_, index) => index),
    (index) => ({ index }),
  ),
  clickedTask: fc.record({ id: fc.constantFrom(...taskIds) }),
  // Inside the panel, so only while it is open.
  openedInside: {
    generate: fc.record({ step: fc.oneof(taskStep, specStep) }),
    when: open,
  },
});

it.effect("the trail and the pin follow a model of the detail panel and the status line", () =>
  Effect.gen(function* () {
    const services = yield* callerContext;
    const { coverage } = yield* Effect.promise(() =>
      propertyTest(readerModel, {
        events,
        maxCommands: 20,
        numRuns: 200,
        seed: 1,
        sut: sutIn(services),
      }),
    );
    assertTestCoverage(coverage, { transitions: 1 });
    expect(coverage.transitions.unknown).toStrictEqual([]);
  }),
);
