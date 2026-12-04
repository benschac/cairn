import { Schema } from "effect";

import { TaskId } from "./ids.ts";
import { Sha } from "./trailers.ts";

/**
 * `.cairn/backfill.json`: the task of each commit on the base branch that predates the
 * `Cairn-Task` trailer. A commit with a trailer goes to the task it names; one without goes to
 * the task this file names, and only when the base branch reaches it. It is written once and
 * kept, so landed work is read from git and this file, never from the manifest.
 */
export const Backfill = Schema.Struct({
  /**
   * Keyed by a plain string that then decodes to a `Sha`: a record keyed by `Sha` itself only
   * selects the keys that pass it and drops the rest, so a short or mistyped sha would vanish.
   * Selection is by the encoded key, so here every key is selected and a bad one fails.
   */
  commits: Schema.Record(Schema.String.pipe(Schema.decodeTo(Sha)), TaskId),
  version: Schema.Literal(1),
});
export type Backfill = typeof Backfill.Type;

export const BackfillJson = Schema.fromJsonString(Backfill);

/** No commit backfilled: what an absent `.cairn/backfill.json` reads as. */
export const emptyBackfill: Backfill = { commits: {}, version: 1 };
