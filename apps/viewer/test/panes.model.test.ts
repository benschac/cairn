import { expect, it } from "@effect/vitest";
import { assertTestCoverage, mergeEventGenerators, propertyTest } from "@xstate/test";
import type { TestSut, TestSutSession } from "@xstate/test";
import { eventsFromSchemas } from "@xstate/test/effect-schema";
import { Context, Effect, Match, Number, Option, Record, Ref, Schema, Scope } from "effect";
import * as fc from "fast-check";
import { setup } from "xstate";
import type { EventFrom, SnapshotFrom } from "xstate";

import { Message } from "../src/message.ts";
import { Pane, Resize } from "../src/panes.ts";
import { update } from "../src/update.ts";
import { loaded } from "./fixtures.ts";

/**
 * The model of the pane dividers, written from spec.viewer.panes and not from the viewer's code. It
 * is `idle` or `resizing`. The context is the widths and, while resizing, the pane, the pointer, its
 * x at the press and the pane's width at the press. The limits are written out here.
 */
const std = Schema.toStandardSchemaV1;

const Widths = Schema.Struct({
  detail: Schema.Finite,
  prd: Schema.Finite,
  spec: Schema.Finite,
  stacks: Schema.Finite,
});
type Widths = typeof Widths.Type;

const Press = Schema.Struct({
  pane: Pane,
  pointer: Schema.Int,
  startWidth: Schema.Finite,
  startX: Schema.Finite,
});

const Facts = Schema.Struct({
  press: Schema.Option(Press),
  widths: Widths,
});
type Facts = typeof Facts.Type;

const limits = {
  detail: { max: 1800, min: 360 },
  prd: { max: 3200, min: 300 },
  spec: { max: 3200, min: 260 },
  stacks: { max: 3200, min: 240 },
} as const;

const ARROW = 24;

const within = (pane: Pane, width: number) =>
  Number.clamp(width, { maximum: limits[pane].max, minimum: limits[pane].min });

const widthsWith = (widths: Widths, pane: Pane, width: number): Widths =>
  Record.set(widths, pane, within(pane, width));

const arrowed = ({
  context,
  event,
}: {
  context: Facts;
  event: { readonly direction: "left" | "right"; readonly pane: Pane };
}) => {
  // The detail panel's divider sits on its left edge, so right makes it narrower.
  const sign = (event.direction === "right" ? 1 : -1) * (event.pane === "detail" ? -1 : 1);
  return {
    context: {
      press: context.press,
      widths: widthsWith(context.widths, event.pane, context.widths[event.pane] + sign * ARROW),
    },
  };
};

const panesModel = setup({
  schemas: {
    context: std(Facts),
    events: {
      movedPointer: std(
        Schema.Struct({
          held: Schema.Boolean,
          pointer: Schema.Int,
          x: Schema.Int,
        }),
      ),
      pressedArrow: std(
        Schema.Struct({
          direction: Schema.Literals(["left", "right"]),
          pane: Pane,
        }),
      ),
      pressedDivider: std(Schema.Struct({ pane: Pane, pointer: Schema.Int, x: Schema.Int })),
      releasedPointer: std(Schema.Struct({ pointer: Schema.Int })),
    },
  },
}).createMachine({
  context: {
    press: Option.none(),
    widths: { detail: 600, prd: 520, spec: 440, stacks: 480 },
  },
  id: "panes",
  initial: "idle",
  states: {
    idle: {
      on: {
        pressedArrow: arrowed,
        pressedDivider: ({ context, event }) => ({
          context: {
            press: Option.some({
              pane: event.pane,
              pointer: event.pointer,
              startWidth: context.widths[event.pane],
              startX: event.x,
            }),
            widths: context.widths,
          },
          target: "resizing",
        }),
      },
    },
    resizing: {
      on: {
        movedPointer: ({ context, event }) =>
          Option.match(context.press, {
            onNone: () => ({}),
            onSome: (press) =>
              event.pointer !== press.pointer
                ? {}
                : !event.held
                  ? { context: { press: Option.none(), widths: context.widths }, target: "idle" }
                  : {
                      context: {
                        press: context.press,
                        widths: widthsWith(
                          context.widths,
                          press.pane,
                          press.startWidth +
                            (press.pane === "detail" ? -1 : 1) * (event.x - press.startX),
                        ),
                      },
                    },
          }),
        pressedArrow: arrowed,
        releasedPointer: ({ context, event }) =>
          Option.exists(context.press, (press) => press.pointer === event.pointer)
            ? { context: { press: Option.none(), widths: context.widths }, target: "idle" }
            : {},
      },
    },
  },
});

type Machine = typeof panesModel;
type ModelEvent = EventFrom<Machine>;

/** What a read compares: the state, the widths and the press. */
interface Seen {
  readonly press: string | null;
  readonly state: string;
  readonly widths: Widths;
}

const pressKey = (press: Option.Option<typeof Press.Type>) =>
  Option.match(press, {
    onNone: () => null,
    onSome: ({ pane, pointer, startWidth, startX }) => `${pane}:${pointer}:${startX}:${startWidth}`,
  });

const projectModel = (snapshot: SnapshotFrom<Machine>): Seen => ({
  press: pressKey(snapshot.context.press),
  state: snapshot.value,
  widths: snapshot.context.widths,
});

/** The Message the key, the press, the move or the release sends for a model event. */
const sent = Match.type<ModelEvent>().pipe(
  Match.discriminator("type")("movedPointer", ({ held, pointer, x }) =>
    Message.MovedResizePointer({ buttons: held ? 1 : 0, pointerId: pointer, x }),
  ),
  Match.discriminator("type")("pressedArrow", ({ direction, pane }) =>
    Message.PressedArrowOnDivider({
      key: direction === "left" ? "ArrowLeft" : "ArrowRight",
      pane,
    }),
  ),
  Match.discriminator("type")("pressedDivider", ({ pane, pointer, x }) =>
    Message.PressedDivider({ maybeWidth: Option.none(), pane, pointerId: pointer, x }),
  ),
  Match.discriminator("type")("releasedPointer", ({ pointer }) =>
    Message.ReleasedResizePointer({ pointerId: pointer }),
  ),
  Match.exhaustive,
);

const makeSession = Effect.gen(function* () {
  // The viewer's update from init, on the demo trace. Commands are dropped.
  const current = yield* Ref.make(loaded);
  return {
    read: () =>
      Effect.runSync(
        Ref.get(current).pipe(
          Effect.map(({ resize, widths }): Seen => ({
            press: Resize.guards.Resizing(resize)
              ? `${resize.pane}:${resize.pointerId}:${resize.startX}:${resize.startWidth}`
              : null,
            state: Resize.guards.Resizing(resize) ? "resizing" : "idle",
            widths,
          })),
        ),
      ),
    send: (event) =>
      Effect.runSync(Ref.update(current, (model) => update(model, sent(event)).model)),
  } satisfies TestSutSession<SnapshotFrom<Machine>, ModelEvent>;
});

/**
 * The test's services, for the effects `@xstate/test` runs outside the test's fiber. The test's
 * `Scope` is left behind: an effect run later acquires in a scope of its own.
 */
const callerContext = Effect.context().pipe(Effect.map(Context.omit(Scope.Scope)));

const sutIn = (services: Context.Context<never>) => {
  const sut: TestSut<SnapshotFrom<Machine>, ModelEvent> = {
    create: () => Effect.runPromiseWith(services)(makeSession),
    projectModel,
  };
  return sut;
};

// A pool of two pointers, so another pointer is generated as often as the pressed one.
const pointer = fc.constantFrom(1, 2);
const x = fc.integer({ max: 4000, min: -4000 });

const events = mergeEventGenerators(eventsFromSchemas(panesModel), {
  movedPointer: fc.record({ held: fc.boolean(), pointer, x }),
  pressedDivider: fc.record({ pane: fc.constantFrom(...Pane.literals), pointer, x }),
  releasedPointer: fc.record({ pointer }),
});

it.effect("the widths and the resize follow a model of the dividers", () =>
  Effect.gen(function* () {
    const services = yield* callerContext;
    const { coverage } = yield* Effect.promise(() =>
      propertyTest(panesModel, {
        events,
        maxCommands: 25,
        numRuns: 200,
        seed: 1,
        sut: sutIn(services),
      }),
    );
    assertTestCoverage(coverage, { transitions: 1 });
    expect(coverage.transitions.unknown).toStrictEqual([]);
  }),
);
