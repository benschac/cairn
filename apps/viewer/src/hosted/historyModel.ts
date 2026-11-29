import { Trace } from "@cairn/contract";
import { DocumentView, Revision, RevisionBody } from "@cairn/contract/hosted";
import { UiSchema } from "@effect/ui";
import { Array, Schema } from "effect";

import { SaveFailure } from "./editorModel.ts";

// THE HISTORY (spec.hosted-launch.workspace-screens)
//
// What the hosted build holds for a PRD's revision history and every fact about it, in one place:
// `HostedModel.history` is one field and `HostedMessage.History` one case, so the screens beside
// this one do not edit these.

/** The revision a `/history/<revision>` address opened: not asked for, on its way, refused, or its text. */
export const Reading = UiSchema.TaggedEnum({
  Failed: { error: Schema.String, revision: Schema.String },
  Loading: { revision: Schema.String },
  None: {},
  /** The text, and the trace the reader draws it from, built once when the text arrives. */
  Read: { body: Schema.toType(RevisionBody), trace: Schema.toType(Trace) },
});
export type Reading = typeof Reading.Type;

/** What the history opens on: the document, its revisions (the PRD's, then the spec's) and the one asked for. */
export const Loaded = Schema.Struct({
  maybeBody: Schema.Option(Schema.toType(RevisionBody)),
  revisions: Schema.Array(Schema.toType(Revision)),
  view: Schema.toType(DocumentView),
});
export type Loaded = typeof Loaded.Type;

/** The history as it loads and as it is used: nothing open, on its way, refused with why, or a list. */
export const History = UiSchema.TaggedEnum({
  Closed: {},
  Failed: { document: Schema.String, error: Schema.String },
  Loading: { document: Schema.String, maybeRevision: Schema.Option(Schema.String) },
  Open: {
    document: Schema.String,
    /** A restore is on its way. */
    isRestoring: Schema.Boolean,
    /** The revision a restore was asked of, which the question under it is about. */
    maybeAsked: Schema.Option(Schema.String),
    /** The newest revision shown when the question opened: the base the restore is on top of. */
    maybeBase: Schema.Option(Schema.String),
    /** Why the last restore added nothing. */
    maybeError: Schema.Option(Schema.String),
    /** The restore found the text already current: the number of the revision it left on top. */
    maybeUnchanged: Schema.Option(Schema.Int),
    /** The number of the revision the last restore made. */
    maybeRestored: Schema.Option(Schema.Int),
    reading: Reading,
    /** Newest first within each kind, as the server lists them; a restore adds the new one at the top. */
    revisions: Schema.Array(Schema.toType(Revision)),
    view: Schema.toType(DocumentView),
  },
});
export type History = typeof History.Type;

/** A hosted build that has opened no history. */
export const NO_HISTORY: History = History.Closed();

/** What happens in the history, named as facts. */
export const HistoryMessage = UiSchema.TaggedEnum({
  /** "Cancel" in the question before a restore. */
  ClickedCancelRestore: {},
  /** "Restore" in the question before a restore: the one that asks the server. */
  ClickedConfirmRestore: {},
  /** "Restore" on a revision, in the list or under the banner: it asks the question first. */
  ClickedRestore: { revision: Schema.String },
  /** The document, its revisions and the revision the address names, or why they did not arrive. */
  SettledLoad: {
    document: Schema.String,
    maybeRevision: Schema.Option(Schema.String),
    result: Schema.Result(Loaded, Schema.String),
  },
  /** `GET /api/documents/:id/revisions/:rev`: one revision's text, or why it did not arrive. */
  SettledReadRevision: {
    document: Schema.String,
    result: Schema.Result(Schema.toType(RevisionBody), Schema.String),
    revision: Schema.String,
  },
  /** The revisions asked for again, after a restore found newer ones than the list showed. */
  SettledReload: {
    document: Schema.String,
    result: Schema.Result(Schema.Array(Schema.toType(Revision)), Schema.String),
  },
  /** `POST /api/documents/:id/restore`: the revision it made, or why it made none. */
  SettledRestore: {
    document: Schema.String,
    result: Schema.Result(Schema.toType(RevisionBody), SaveFailure),
    revision: Schema.String,
  },
});
export type HistoryMessage = typeof HistoryMessage.Type;

/** The revisions of one kind, newest first. */
export const revisionsOfKind = (
  revisions: ReadonlyArray<Revision>,
  kind: Revision["kind"],
): ReadonlyArray<Revision> => Array.filter(revisions, (revision) => revision.kind === kind);
