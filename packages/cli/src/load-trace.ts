import type {
  Config,
  Judgment,
  Judgments,
  Manifest,
  Note,
  TaskId,
  TaskStatus,
  TraceJudgment,
} from "@prddd/contract";
import { inputsOf } from "@prddd/core/judging/questions";
import { rollupOf } from "@prddd/core/rollup";
import { traceOf } from "@prddd/core/trace";
import type { TraceInput } from "@prddd/core/trace";
import { Array, Effect, Equal, Option, Record, Schema, Struct } from "effect";
import { HttpServerRespondable, HttpServerResponse } from "effect/http";

import { Git } from "./git.ts";
import { inputHashesOf } from "./judge.ts";
import { TraceStore } from "./trace-store.ts";
import {
  loadBackfill,
  loadConfig,
  loadEvents,
  loadJudgments,
  loadManifest,
  loadPrd,
  loadSpec,
  loadSpecIndex,
} from "./workspace.ts";

/**
 * `judgments` with `stale` decided: recompute `inputsOf` and `inputHashesOf`, and a judgment is
 * stale when its target's hash differs or its target has none any more (see `spec.server`). When
 * the hashes cannot be computed, no judgment can be shown to be current, so all are stale.
 */
const staleMarked = Effect.fn("staleMarked")(function* (
  judgments: ReadonlyArray<Judgment>,
  inputs: Pick<TraceInput, "manifest" | "prd" | "spec" | "specIndex"> & { readonly config: Config },
) {
  if (Array.isReadonlyArrayEmpty(judgments)) {
    return [];
  }
  const { config, manifest, prd, spec, specIndex } = inputs;
  const tested = Array.isReadonlyArrayNonEmpty(config.routing.catalog.models)
    ? specIndex
    : undefined;
  const hashes = yield* inputHashesOf(inputsOf(prd, spec, manifest, tested), config).pipe(
    Effect.orElseSucceed(() => []),
  );
  return Array.map(judgments, (judgment): TraceJudgment => ({
    ...judgment,
    stale: !Array.some(
      hashes,
      // `prd plan` stamps a `history` judgment with the PRD's hash, so it is stale only when its task is gone.
      ({ hash, target }) =>
        Equal.equals(target, judgment.target) &&
        (judgment.question === "history" || hash === judgment.inputHash),
    ),
  }));
});

/** What `traceOf` reads for `manifest`, which the caller has read: every other input is loaded here. */
const traceInputOf = Effect.fn("traceInputOf")(function* (manifest: Manifest) {
  const git = yield* Git;
  const [prd, spec, specIndex, events, config, saved, backfill] = yield* Effect.all([
    loadPrd,
    loadSpec,
    loadSpecIndex,
    loadEvents,
    loadConfig,
    // An unreadable judgments.json must not stop `prd approve` or `prd status`: show none.
    Effect.orElseSucceed(loadJudgments, () => Option.none<Judgments>()),
    loadBackfill,
  ]);
  const commits = yield* git.log(manifest, backfill);
  const index = Option.match(specIndex, { onNone: () => [], onSome: Struct.get("sections") });
  const judgments = yield* staleMarked(
    Option.match(saved, { onNone: () => [], onSome: Struct.get("judgments") }),
    { config, manifest, prd, spec, specIndex: index },
  );
  return {
    backfill,
    commits,
    config,
    events,
    judgments,
    manifest,
    notes: [],
    prd,
    rollup: rollupOf,
    spec,
    specIndex: index,
  } satisfies TraceInput;
});

/**
 * Everything `traceOf` reads, from the main checkout's `.cairn/` files and from git: the PRD and
 * spec, the manifest, the spec index, events, config and backfill when present, and the commits
 * `Git.log` reads for the backfill. The judgments are `judgments.json`'s, each marked stale when its
 * `inputHash` is no longer the one `inputHashesOf` gives its target. Notes are in `cairn.db`,
 * which `loadInputWithNotes` adds, so these have none.
 */
export const loadTraceInput = Effect.flatMap(loadManifest, (manifest) => traceInputOf(manifest));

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

/**
 * Each of `manifest`'s tasks with the status `prd status` derives for it from Git and the events.
 * The manifest stores no status, so a caller that has to know which tasks have started reads it here.
 */
export const derivedStatusesOf = Effect.fn("derivedStatusesOf")(function* (manifest: Manifest) {
  const input = yield* traceInputOf(manifest);
  const trace = traceOf(input);
  return Record.fromEntries(
    Array.map(trace.tasks, ({ id, status }): readonly [TaskId, TaskStatus] => [id, status]),
  );
});
