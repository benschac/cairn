import type { Note } from "@prddd/contract";
import { rollupOf } from "@prddd/core/rollup";
import { traceOf } from "@prddd/core/trace";
import type { TraceInput } from "@prddd/core/trace";
import { Effect, Option, Schema, Struct } from "effect";
import { HttpServerRespondable, HttpServerResponse } from "effect/http";

import { Git } from "./git.ts";
import { TraceStore } from "./trace-store.ts";
import {
  loadConfig,
  loadEvents,
  loadManifest,
  loadPrd,
  loadSpec,
  loadSpecIndex,
} from "./workspace.ts";

/**
 * Everything `traceOf` reads, from the main checkout's `.cairn/` files and from git: the PRD and
 * spec, the manifest, the spec index and events and config when present, and the commits `Git.log`
 * reads for the manifest. No judgments yet, so the Trace has none. Notes are in `cairn.db`, which
 * `loadInputWithNotes` adds, so these have none.
 */
export const loadTraceInput = Effect.gen(function* () {
  const git = yield* Git;
  const [prd, spec, manifest, specIndex, events, config] = yield* Effect.all([
    loadPrd,
    loadSpec,
    loadManifest,
    loadSpecIndex,
    loadEvents,
    loadConfig,
  ]);
  const commits = yield* git.log(manifest);
  return {
    commits,
    config,
    events,
    judgments: [],
    manifest,
    notes: [],
    prd,
    rollup: rollupOf,
    spec,
    specIndex: Option.match(specIndex, { onNone: () => [], onSome: Struct.get("sections") }),
  } satisfies TraceInput;
});

/**
 * A note row in `cairn.db` that does not decode. The Trace is not built, and the caller reports it
 * and carries on: the server answers `500` with this error as JSON and goes on serving, the trace
 * stream emits it, and `prd status --json` fails with it.
 */
export class NoteUnreadable
  extends Schema.TaggedError<NoteUnreadable, { readonly brand: unique symbol }>()(
    "NoteUnreadable",
    { issue: Schema.String },
  )
  implements HttpServerRespondable.Respondable
{
  override get message() {
    return `A note in cairn.db does not decode: ${this.issue}`;
  }

  operationError() {
    return {
      code: "note-unreadable",
      hint: "Correct or remove the note row in .cairn/cairn.db and retry.",
      field: null,
    };
  }

  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(NoteUnreadable)(this, { status: 500 });
  }
}

/** `notes` with a row that does not decode failing as `NoteUnreadable` instead of a `SchemaError`. */
export const readableNotes = <E, R>(
  notes: Effect.Effect<ReadonlyArray<Note>, E | Schema.SchemaError, R>,
) =>
  Effect.catchIf(notes, Schema.isSchemaError, (error) =>
    Effect.fail(new NoteUnreadable({ issue: error.message })),
  );

/** The notes in the main checkout's `cairn.db`, as the server and `prd status --json` read them. */
export const storedNotes = readableNotes(TraceStore.use((store) => store.notes));

/** `loadTraceInput` with the notes `notes` reads. */
export const loadInputWithNotes = <E, R>(notes: Effect.Effect<ReadonlyArray<Note>, E, R>) =>
  Effect.gen(function* () {
    const [input, read] = yield* Effect.all([loadTraceInput, notes]);
    return Struct.assign(input, { notes: read });
  });

/** The `Trace` of the repository (see `spec.server`). */
export const loadTrace = Effect.map(loadTraceInput, traceOf);
