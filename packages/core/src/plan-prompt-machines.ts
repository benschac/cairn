import { DraftPromptEvents, ManifestReviewEvents } from "@prddd/contract";
import { setupEffect } from "@xstate/effect";
import { Option, Record, Schema, String } from "effect";

import { DraftAnswer } from "./statements.ts";

const choices: Readonly<Record<string, "accept" | "delete" | "rewrite">> = {
  a: "accept",
  accept: "accept",
  d: "delete",
  delete: "delete",
  r: "rewrite",
  rewrite: "rewrite",
};

/** A line at the choice prompt is a command. At the rewrite prompt it is literal text. */
export const draftPromptMachine = setupEffect({
  schemas: { context: Schema.Struct({ answer: DraftAnswer }), events: DraftPromptEvents },
}).createMachine({
  context: { answer: { _tag: "skip" } },
  id: "draftPrompt",
  initial: "choosing",
  states: {
    choosing: {
      on: {
        answer: ({ event }) => {
          const choice = Option.getOrElse(
            Record.get(choices, String.toLowerCase(event.text)),
            () => "skip" as const,
          );
          return choice === "rewrite"
            ? { target: "rewriting" }
            : { target: "answered", context: { answer: { _tag: choice } } };
        },
        closed: { target: "closed" },
      },
    },
    rewriting: {
      on: {
        answer: ({ event }) => ({
          target: "answered",
          context: { answer: { _tag: "rewrite", text: event.text } },
        }),
        closed: { target: "closed" },
      },
    },
    answered: { type: "final" },
    closed: { type: "final" },
  },
});

/** A manifest can be accepted only after the previous undo has been checked and displayed. */
export const manifestReviewMachine = setupEffect({
  schemas: { context: Schema.Struct({ number: Schema.Number }), events: ManifestReviewEvents },
}).createMachine({
  context: { number: 0 },
  id: "manifestReview",
  initial: "reviewing",
  states: {
    reviewing: {
      on: {
        accepted: { target: "accepted" },
        declined: { target: "declined" },
        undoRequested: ({ event }) => ({ target: "undoing", context: { number: event.number } }),
      },
    },
    undoing: { on: { undoFinished: { target: "reviewing" } } },
    accepted: { type: "final" },
    declined: { type: "final" },
  },
});
