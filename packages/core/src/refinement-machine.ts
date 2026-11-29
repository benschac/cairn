import { RefinementContext, RefinementEvents, RefinementInput } from "@cairn/contract";
import { setupEffect } from "@xstate/effect";
import { Array } from "effect";

/** Each replacement is judged once in the next round. The last round may report findings only. */
export const refinementMachine = setupEffect({
  schemas: { context: RefinementContext, events: RefinementEvents, input: RefinementInput },
}).createMachine({
  context: ({ input }) => ({ maxRounds: input.maxRounds, pending: [], round: 0 }),
  id: "refinement",
  initial: "ready",
  states: {
    ready: { on: { targets: advance } },
    splitting: { on: { targets: advance } },
    reporting: { on: { targets: { target: "finished" } } },
    finished: { type: "final" },
  },
});

function advance({
  context: before,
  event,
}: {
  readonly context: typeof RefinementContext.Type;
  readonly event: typeof RefinementEvents.targets.Type;
}) {
  if (Array.isReadonlyArrayEmpty(event.pending)) {
    return { target: "finished" as const };
  }
  const round = before.round + 1;
  return {
    target: round >= before.maxRounds ? ("reporting" as const) : ("splitting" as const),
    context: { maxRounds: before.maxRounds, pending: event.pending, round },
  };
}
