import { DocumentView, RevisionBody, RevisionKind } from "@cairn/contract/hosted";
import { UiSchema } from "@effect/ui";
import { Option, Schema } from "effect";

import { HostedRoute } from "./route.ts";

// THE EDITOR (spec.hosted-launch.workspace-screens)
//
// What the hosted build holds for the markdown editor, and every fact about it, in one place:
// `HostedModel.editor` is one field and `HostedMessage.Editor` one case, so the screens that come
// after this one add their own beside them without editing these.

/** A revision someone else saved while the draft was open, and whether their text is shown beside it. */
export const Stale = Schema.Struct({
  current: Schema.toType(RevisionBody),
  isTheirsShown: Schema.Boolean,
});
export type Stale = typeof Stale.Type;

/** What the editor opens on: the text of one revision of a document, and a draft the browser kept for it. */
export const Loaded = Schema.Struct({
  /** The revision the text is of, which a save names as its base. */
  base: Schema.String,
  kind: RevisionKind,
  markdown: Schema.String,
  maybeDraft: Schema.Option(Schema.String),
  view: Schema.toType(DocumentView),
});
export type Loaded = typeof Loaded.Type;

/** Why a save did not make a revision: someone else's revision is the current one, or the server refused. */
export const SaveFailure = UiSchema.TaggedEnum({
  Refused: { message: Schema.String },
  Stale: { current: Schema.toType(RevisionBody) },
});
export type SaveFailure = typeof SaveFailure.Type;

/** The screen a person was heading to when the editor asked whether to leave a draft. */
export const Leaving = Schema.Struct({
  /** Back or Forward already moved the address there, so the browser's history is not written again. */
  isAddressMoved: Schema.Boolean,
  route: HostedRoute,
});
export type Leaving = typeof Leaving.Type;

/**
 * The editor as it loads and as it is used: nothing open, the text on its way, refused or
 * unreachable with why, or a draft open.
 */
export const Editor = UiSchema.TaggedEnum({
  Closed: {},
  Failed: { document: Schema.String, error: Schema.String },
  Loading: { document: Schema.String, kind: RevisionKind },
  Open: {
    /** The revision a save is based on. */
    base: Schema.String,
    document: Schema.String,
    /** What the textarea holds. */
    draft: Schema.String,
    /** The draft was copied to the clipboard, from the stale-save banner. */
    isDraftCopied: Schema.Boolean,
    isPreview: Schema.Boolean,
    isSaving: Schema.Boolean,
    /** A write of the draft to the browser's storage is waiting for its second to pass. */
    isStoreScheduled: Schema.Boolean,
    kind: RevisionKind,
    /** The revision the editor opened on, whose draft the browser may hold under its key. */
    loadedBase: Schema.String,
    maybeError: Schema.Option(Schema.String),
    maybeLeaving: Schema.Option(Leaving),
    /** The number of the revision the last save made. */
    maybeSaved: Schema.Option(Schema.Int),
    maybeStale: Schema.Option(Stale),
    /** The text of `base`: what the draft is compared with. */
    saved: Schema.String,
    view: Schema.toType(DocumentView),
  },
});
export type Editor = typeof Editor.Type;

/** A hosted build that has opened no editor. */
export const NO_EDITOR: Editor = Editor.Closed();

/** Whether a draft is open that holds text no revision has. */
export const isUnsaved = (editor: Editor): boolean =>
  Editor.guards.Open(editor) && editor.draft !== editor.saved;

/** The text of an unsaved draft and the key the browser keeps it under; none when nothing is unsaved. */
export const draftKeptOf = (
  editor: Editor,
): Option.Option<{ readonly key: string; readonly text: string }> =>
  Editor.guards.Open(editor) && isUnsaved(editor)
    ? Option.some({
        key: draftKeyOf(editor.document, editor.kind, editor.base),
        text: editor.draft,
      })
    : Option.none();

/** Where the browser keeps a draft: the document, the kind and the revision it is based on. */
export const draftKeyOf = (document: string, kind: RevisionKind, base: string): string =>
  `${document}:${kind}:${base}`;

/** What happens in the editor, named as facts. */
export const EditorMessage = UiSchema.TaggedEnum({
  /** The textarea's text changed. */
  ChangedDraft: { text: Schema.String },
  /** "Copy my draft" in the stale-save banner. */
  ClickedCopyDraft: {},
  /** "PRD" or "Spec": the text to edit. */
  ClickedKind: { kind: RevisionKind },
  /** "Leave" in the question about an unsaved draft. */
  ClickedLeave: {},
  /** "Preview". */
  ClickedPreview: {},
  /** "Save". */
  ClickedSave: {},
  /** "Save over it" in the stale-save banner. */
  ClickedSaveOver: {},
  /** "Show their version" or "Hide their version" in the stale-save banner. */
  ClickedShowTheirs: {},
  /** "Stay" in the question about an unsaved draft. */
  ClickedStay: {},
  /** The clipboard took the draft, or refused it. */
  CompletedCopyDraft: { isCopied: Schema.Boolean },
  /** The browser kept the draft, or dropped it. */
  CompletedKeepDraft: {},
  /** The second between two writes of the draft to the browser's storage has passed. */
  ElapsedStoreDelay: {},
  /** The text of the revision to edit, or why it did not arrive. */
  SettledLoad: {
    document: Schema.String,
    kind: RevisionKind,
    result: Schema.Result(Loaded, Schema.String),
  },
  /** `POST /api/documents/:id/revisions`: the revision it made, or why it made none. */
  SettledSave: {
    base: Schema.String,
    document: Schema.String,
    result: Schema.Result(Schema.toType(RevisionBody), SaveFailure),
  },
});
export type EditorMessage = typeof EditorMessage.Type;
