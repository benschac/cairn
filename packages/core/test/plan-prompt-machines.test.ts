import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { initialTransition, transition } from "xstate";

import { draftPromptMachine, manifestReviewMachine, refinementMachine } from "../src/index.ts";

it.prop(
  "a rewrite treats its next line literally and ignores later answers",
  [Schema.String],
  ([text]) => {
    const [choosing] = initialTransition(draftPromptMachine);
    const [rewriting] = transition(draftPromptMachine, choosing, { type: "answer", text: "r" });
    const [answered] = transition(draftPromptMachine, rewriting, { type: "answer", text });
    expect(answered.value).toBe("answered");
    expect(answered.context.answer).toEqual({ _tag: "rewrite", text });
    const [after] = transition(draftPromptMachine, answered, { type: "closed" });
    expect(after).toBe(answered);
  },
);

it("acceptance waits until the requested undo has finished", () => {
  const [reviewing] = initialTransition(manifestReviewMachine);
  const [undoing] = transition(manifestReviewMachine, reviewing, {
    type: "undoRequested",
    number: 2,
  });
  const [premature] = transition(manifestReviewMachine, undoing, { type: "accepted" });
  expect(premature.value).toBe("undoing");
  const [ready] = transition(manifestReviewMachine, premature, { type: "undoFinished" });
  const [accepted] = transition(manifestReviewMachine, ready, { type: "accepted" });
  expect(accepted.value).toBe("accepted");
  expect(transition(manifestReviewMachine, accepted, { type: "declined" })[0]).toBe(accepted);
});

it("a reporting round cannot schedule another split, even if a caller supplies targets", () => {
  const [ready] = initialTransition(refinementMachine, { maxRounds: 1 });
  const targets = { type: "targets" as const, pending: ["a"] };
  const [reporting] = transition(refinementMachine, ready, targets);
  expect(reporting.value).toBe("reporting");
  const [finished] = transition(refinementMachine, reporting, targets);
  expect(finished.value).toBe("finished");
  expect(transition(refinementMachine, finished, targets)[0]).toBe(finished);
});
