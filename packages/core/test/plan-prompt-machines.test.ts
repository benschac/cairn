import { expect, it } from "@effect/vitest";
import { Array, Schema } from "effect";
import { initialTransition, transition } from "xstate";

import { draftPromptMachine, manifestReviewMachine } from "../src/plan-prompt-machines.ts";
import { refinementMachine } from "../src/refinement-machine.ts";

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
    const [again] = transition(draftPromptMachine, answered, { type: "answer", text: "a" });
    expect(again).toBe(answered);
  },
);

it("a choice is read in any case, and a line that is no choice skips the draft", () => {
  const [choosing] = initialTransition(draftPromptMachine);
  Array.forEach(
    [
      ["A", { _tag: "accept" }],
      ["DELETE", { _tag: "delete" }],
      ["", { _tag: "skip" }],
      ["rewrite it", { _tag: "skip" }],
    ] as const,
    ([text, answer]) => {
      const [answered] = transition(draftPromptMachine, choosing, { type: "answer", text });
      expect(answered.value).toBe("answered");
      expect(answered.context.answer).toEqual(answer);
    },
  );
});

it("end of input closes either prompt without an answer", () => {
  const [choosing] = initialTransition(draftPromptMachine);
  const [rewriting] = transition(draftPromptMachine, choosing, { type: "answer", text: "R" });
  expect(rewriting.value).toBe("rewriting");
  Array.forEach([choosing, rewriting], (open) => {
    const [closed] = transition(draftPromptMachine, open, { type: "closed" });
    expect(closed.value).toBe("closed");
    expect(closed.context.answer).toEqual({ _tag: "skip" });
    expect(transition(draftPromptMachine, closed, { type: "answer", text: "a" })[0]).toBe(closed);
  });
});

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

it("every round before the last splits, the last reports, and no targets ends any round", () => {
  const targets = { type: "targets" as const, pending: ["a"] };
  const none = { type: "targets" as const, pending: [] };
  Array.forEach(Array.range(2, 5), (maxRounds) => {
    const [ready] = initialTransition(refinementMachine, { maxRounds });
    expect(transition(refinementMachine, ready, none)[0].value).toBe("finished");
    const last = Array.reduce(Array.range(1, maxRounds - 1), ready, (before, round) => {
      const [splitting] = transition(refinementMachine, before, targets);
      expect(splitting.value).toBe("splitting");
      expect(splitting.context.round).toBe(round);
      expect(transition(refinementMachine, splitting, none)[0].value).toBe("finished");
      return splitting;
    });
    const [reporting] = transition(refinementMachine, last, targets);
    expect(reporting.value).toBe("reporting");
    expect(reporting.context.round).toBe(maxRounds);
  });
});
