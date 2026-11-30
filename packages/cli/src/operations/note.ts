import { operations } from "@prddd/contract";
import { Effect, Layer, Option, Struct } from "effect";
import { planOf } from "../commands/link.ts";
import { addAt, judgeFor } from "../commands/note.ts";
import { loadConfig } from "../workspace.ts";
import { TraceStore } from "../trace-store.ts";
import { linkError, tokensFor, gitOfCheckout } from "./link.ts";
import { stepsOfArgs } from "../link-args.ts";
import { toolFailure } from "./tool-error.ts";
import { viewerBase } from "./serve.ts";
export const noteFailure = toolFailure(
  "note-failed",
  "Check the note ID, session and link arguments.",
);
export const noteAddOperation = Struct.assign(operations["note-add"], {
  run: Effect.fn("note.addOperation")(function* (
    input: (typeof operations)["note-add"]["input"]["Type"],
  ) {
    const plan = yield* planOf;
    // An anchor fails as the CLI's link arguments do, so both interfaces give the same error.
    const steps = yield* Effect.fromResult(stepsOfArgs(tokensFor(input.anchor), plan)).pipe(
      Effect.mapError(linkError),
    );
    const base = yield* viewerBase;
    const { note, link } = yield* addAt(
      {
        author: input.author,
        kind: input.kind,
        body: Option.some(input.body),
        session: Option.fromNullOr(input.session),
      },
      steps,
      base,
    );
    return { id: note.id, link };
  }, Effect.mapError(noteFailure)),
});
export const liveNoteAddOperation = Struct.assign(noteAddOperation, {
  run: (input: (typeof operations)["note-add"]["input"]["Type"]) =>
    noteAddOperation
      .run(input)
      .pipe(
        Effect.provide(
          Layer.mergeAll(
            TraceStore.layer,
            gitOfCheckout,
            Layer.unwrap(Effect.map(loadConfig, judgeFor)),
          ),
        ),
        Effect.mapError(noteFailure),
      ),
});
export const liveNoteResolveOperation = Struct.assign(operations["note-resolve"], {
  run: ({ id }: (typeof operations)["note-resolve"]["input"]["Type"]) =>
    Effect.flatMap(TraceStore, (store) => store.resolveNote(id)).pipe(
      Effect.map((note) => ({ id: note.id })),
      Effect.provide(TraceStore.layer),
      Effect.mapError(noteFailure),
    ),
});
