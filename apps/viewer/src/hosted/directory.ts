import { Trace } from "@prddd/contract";
import { Document, DocumentView, Entitlements } from "@prddd/contract/hosted";
import { UiSchema } from "@effect/ui";
import { Schema } from "effect";

import { Rejection } from "./settings.ts";

// THE PRD LIST AND THE READER'S DOCUMENT (spec.hosted-launch.workspace-screens)
//
// Everything the hosted build holds for a workspace's PRDs, and every fact about them, in one place:
// `HostedModel.documents` is one field and `HostedMessage.Documents` one case, so the screens that
// come after this one add their own beside them without editing these.

/** The PRDs a workspace holds with the plan it is on, once both have arrived. */
export const Loaded = Schema.Struct({
  documents: Schema.Array(Schema.toType(Document)),
  entitlements: Schema.toType(Entitlements),
});
export type Loaded = typeof Loaded.Type;

/** The workspace's PRD list as it loads: on its way, refused or unreachable with why, or here. */
export const Directory = UiSchema.TaggedEnum({
  Failed: { error: Schema.String, workspace: Schema.String },
  Idle: {},
  Listed: { loaded: Loaded, workspace: Schema.String },
  Loading: { workspace: Schema.String },
});
export type Directory = typeof Directory.Type;

/** The dimensions a new PRD reserves: it counts as a PRD and, being private, as a private PRD. */
export const NewPrdDimension = Schema.Literals(["prds", "privatePrds"]);
export type NewPrdDimension = typeof NewPrdDimension.Type;

/** What the list screen is doing besides listing: nothing, explaining a limit, asking, or renaming. */
export const Action = UiSchema.TaggedEnum({
  /** A request that makes a PRD is out: a new one or an import. Another cannot start. */
  Creating: { label: Schema.String, workspace: Schema.String },
  Idle: {},
  /** The note a button opened instead of sending a request that would not fit. */
  Limited: {
    allowed: Schema.Int,
    dimension: NewPrdDimension,
    plan: Schema.String,
    used: Schema.Int,
  },
  /** A request the server (or the file) refused, with the reason. */
  Refused: { message: Schema.String },
  Renaming: {
    id: Schema.String,
    isSaving: Schema.Boolean,
    maybeError: Schema.Option(Schema.String),
    title: Schema.String,
  },
});
export type Action = typeof Action.Type;

/** What the reader says of a PRD that is `Unavailable`. */
export const NOT_AVAILABLE = "Not available";

/** The PRD the reader shows, as it loads. Its trace is the PRD alone: no spec, no tasks. */
export const Opened = UiSchema.TaggedEnum({
  Closed: {},
  Failed: { document: Schema.String, error: Schema.String },
  Loading: { document: Schema.String },
  Shown: {
    document: Schema.String,
    trace: Schema.toType(Trace),
    view: Schema.toType(DocumentView),
  },
  /** A PRD a visitor with no account was refused, or lost when the room revoked access or made it private. */
  Unavailable: { document: Schema.String },
});
export type Opened = typeof Opened.Type;

export const DocumentsModel = Schema.Struct({
  action: Action,
  directory: Directory,
  /** The text of the title filter, which the list was asked for when it was typed. */
  filter: Schema.String,
  /** The clipboard took the `prd connect` command the reader's card offers. */
  isConnectCopied: Schema.Boolean,
  opened: Opened,
});
export type DocumentsModel = typeof DocumentsModel.Type;

/** A hosted build that has opened no workspace and no PRD. */
export const NO_DOCUMENTS: DocumentsModel = {
  action: Action.Idle(),
  directory: Directory.Idle(),
  filter: "",
  isConnectCopied: false,
  opened: Opened.Closed(),
};

/** What happens on the PRD list and in the reader of a hosted PRD, named as facts. */
export const DocumentsMessage = UiSchema.TaggedEnum({
  /** The title filter's text changed. */
  ChangedFilter: { query: Schema.String },
  /** The new title's field changed, while a PRD is being renamed. */
  ChangedRename: { title: Schema.String },
  /** The file picker settled: the files chosen, none when it was dismissed. */
  ChoseImportFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  /** "Copy command" on the reader's "Connect implementation" card. */
  ClickedCopyConnect: { command: Schema.String },
  /** "Cancel" beside a PRD's new title. */
  ClickedCancelRename: {},
  /** "Dismiss" on a note or a refusal. */
  ClickedDismissNotice: {},
  /** The clipboard took the command, or refused it. */
  CompletedCopyConnect: { isCopied: Schema.Boolean },
  /** "Import markdown". */
  ClickedImport: {},
  /** "New PRD", or "Write a PRD" in the empty workspace. */
  ClickedNewPrd: {},
  /** "Rename" on a PRD in the list. */
  ClickedRename: { id: Schema.String },
  /** `POST /api/workspaces/:id/documents` for "New PRD": the PRD it made, or why it did not. */
  SettledCreate: {
    result: Schema.Result(Schema.toType(Document), Schema.String),
    workspace: Schema.String,
  },
  /** The same route for an imported file: the PRD it made, or why it did not. */
  SettledImport: {
    result: Schema.Result(Schema.toType(Document), Schema.String),
    workspace: Schema.String,
  },
  /** `GET /api/documents/:id`: the PRD to read, or why it did not arrive. */
  SettledLoadDocument: {
    document: Schema.String,
    result: Schema.Result(Schema.toType(DocumentView), Rejection),
  },
  /** The workspace's documents and entitlements, for the filter they were asked with. */
  SettledLoadWorkspace: {
    filter: Schema.String,
    result: Schema.Result(Loaded, Schema.String),
    workspace: Schema.String,
  },
  /** `PATCH /api/documents/:id`: the renamed PRD, or why it was not. */
  SettledRename: {
    id: Schema.String,
    result: Schema.Result(Schema.toType(Document), Schema.String),
  },
  /** The new title's form: "Save", or Enter in the field. */
  SubmittedRename: {},
});
export type DocumentsMessage = typeof DocumentsMessage.Type;
