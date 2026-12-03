import { RevisionKind, atLeast } from "@prddd/contract/hosted";
import { Command, UiStruct } from "@effect/ui";
import { Array, Effect, Option, Predicate, Result, Schema } from "effect";
import { FetchHttpClient } from "effect/http";

import { hostedMessage } from "../message.ts";
import type { Model } from "../model.ts";
import { ReplaceUrl } from "../route.ts";
import type { Return } from "../update.ts";
import { fetchDocument, fetchRevision, saveRevision } from "./api.ts";
import {
  Editor,
  EditorMessage,
  SaveFailure,
  draftKeptOf,
  draftKeyOf,
  isUnsaved,
  type Loaded,
} from "./editorModel.ts";
import { Guarded, guard } from "./guard.ts";
import { HostedMessage } from "./message.ts";
import { Account, type HostedModel } from "./model.ts";
import { HostedRoute, pathOfRoute } from "./route.ts";

// WHAT THE EDITOR DOES. `update.ts` calls `editorEntered` when a route opens, `askedBeforeLeaving`
// before it leaves a draft and `editorUpdated` for each `EditorMessage`; nothing else of it is
// shared.

/** A fact of the editor, as the hosted Message that carries it. */
export const editorMessage = (message: EditorMessage) =>
  hostedMessage(HostedMessage.Editor({ message }));

/** How long the browser's copy of a draft may lag behind the textarea: it is written once in this. */
const STORE_INTERVAL = "1 second";

type Commands = NonNullable<Return["commands"]>;

type Open = Extract<Editor, { readonly _tag: "Open" }>;

// THE BROWSER'S COPY OF A DRAFT

/** The draft the browser kept under `key`, if it kept one. */
export const readDraft = (key: string): Effect.Effect<Option.Option<string>> =>
  Effect.try(() => Option.fromNullOr(localStorage.getItem(key))).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );

/** Keeps a draft in the browser; a browser that will not keep it is left alone. */
export const storeDraft = (key: string, text: string): Effect.Effect<void> =>
  Effect.try(() => localStorage.setItem(key, text)).pipe(Effect.ignore);

/** Drops the drafts the browser kept under these keys. */
export const clearDrafts = (keys: ReadonlyArray<string>): Effect.Effect<void> =>
  Effect.forEach(
    keys,
    (key) => Effect.try(() => localStorage.removeItem(key)).pipe(Effect.ignore),
    {
      discard: true,
    },
  );

// COMMANDS

/**
 * What the editor opens on: the document, and the text of the revision to edit, which is the PRD's
 * unless the spec was asked for, with the draft the browser kept for that revision when its text
 * differs.
 */
const loadEditor = Effect.fn("loadEditor")(function* (document: string, kind: Loaded["kind"]) {
  const view = yield* fetchDocument(document).pipe(Effect.mapError((refused) => refused.message));
  const target =
    kind === "prd"
      ? { base: view.current.prd, markdown: view.markdown }
      : yield* Option.match(Option.fromNullOr(view.current.spec), {
          onNone: () => Effect.fail("This PRD has no spec to edit."),
          onSome: (revision) =>
            Effect.map(fetchRevision(view.id, revision), ({ id, markdown }) => ({
              base: id,
              markdown,
            })),
        });
  const maybeDraft = yield* readDraft(draftKeyOf(document, kind, target.base));
  return {
    base: target.base,
    kind,
    markdown: target.markdown,
    maybeDraft: Option.filter(maybeDraft, (draft) => draft !== target.markdown),
    view,
  };
});

/** Asks `GET /api/documents/:id` (and the spec's revision) for the text to edit. */
export const LoadEditor = Command.make(
  "LoadEditor",
  { args: { document: Schema.String, kind: RevisionKind }, mode: "switch" },
  ({ document, kind }) =>
    loadEditor(document, kind).pipe(
      Effect.result,
      Effect.map((result) => editorMessage(EditorMessage.SettledLoad({ document, kind, result }))),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks `POST /api/documents/:id/revisions` to save a draft on top of `base`. */
export const SaveRevision = Command.make(
  "SaveRevision",
  {
    args: {
      base: Schema.String,
      document: Schema.String,
      kind: RevisionKind,
      markdown: Schema.String,
    },
  },
  ({ base, document, kind, markdown }) =>
    saveRevision(document, { base, kind, markdown }).pipe(
      Effect.result,
      Effect.map((result) => editorMessage(EditorMessage.SettledSave({ base, document, result }))),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Keeps the draft in the browser, so a reload brings it back. */
export const StoreDraft = Command.make(
  "StoreDraft",
  { args: { key: Schema.String, text: Schema.String } },
  ({ key, text }) =>
    storeDraft(key, text).pipe(Effect.as(editorMessage(EditorMessage.CompletedKeepDraft()))),
);

/** Drops drafts from the browser: a save made them revisions, or the text came back to what it was. */
export const ClearDrafts = Command.make(
  "ClearDrafts",
  { args: { keys: Schema.Array(Schema.String) } },
  ({ keys }) =>
    clearDrafts(keys).pipe(Effect.as(editorMessage(EditorMessage.CompletedKeepDraft()))),
);

/** Lets a second pass before the draft is written to the browser again. */
export const WaitToStoreDraft = Command.make("WaitToStoreDraft", { args: {} }, () =>
  Effect.sleep(STORE_INTERVAL).pipe(Effect.as(editorMessage(EditorMessage.ElapsedStoreDelay()))),
);

/** Writes the draft to the clipboard, and says whether the browser took it. */
export const CopyDraft = Command.make("CopyDraft", { args: { text: Schema.String } }, ({ text }) =>
  Effect.tryPromise({
    catch: () => "The clipboard refused the draft.",
    try: () => navigator.clipboard.writeText(text),
  }).pipe(
    Effect.result,
    Effect.map((result) =>
      editorMessage(EditorMessage.CompletedCopyDraft({ isCopied: Result.isSuccess(result) })),
    ),
  ),
);

// THE MODEL

const withEditor = (model: Model, hosted: HostedModel, editor: Editor): Model =>
  UiStruct.evolve(model, {
    maybeHosted: () => Option.some(UiStruct.evolve(hosted, { editor: () => editor })),
  });

/** The text a draft is kept under in the browser for the revision it is based on. */
const keyOf = (open: Open): string => draftKeyOf(open.document, open.kind, open.base);

/**
 * What leaving an editor does to its draft: an unsaved one is kept in the browser, so it comes back,
 * and a draft the person typed back to the saved text, whose browser copy is still to be dropped, is
 * dropped now.
 */
const keptOf = (editor: Editor): Commands =>
  Option.match(draftKeptOf(editor), {
    onNone: () =>
      Editor.guards.Open(editor) && editor.isStoreScheduled
        ? [ClearDrafts.make({ keys: [keyOf(editor)] })]
        : [],
    onSome: (kept) => [StoreDraft.make(kept)],
  });

/** The editor opened on what `loaded` holds: the draft the browser kept, else the revision's text. */
const openedOn = (document: string, loaded: Loaded): Editor =>
  Editor.Open({
    base: loaded.base,
    document,
    draft: Option.getOrElse(loaded.maybeDraft, () => loaded.markdown),
    isDraftCopied: false,
    isPreview: false,
    isSaving: false,
    isStoreScheduled: false,
    kind: loaded.kind,
    loadedBase: loaded.base,
    maybeError: Option.none(),
    maybeLeaving: Option.none(),
    maybeSaved: Option.none(),
    maybeStale: Option.none(),
    saved: loaded.markdown,
    view: loaded.view,
  });

// ENTERING AND LEAVING A ROUTE

/** Whether the editor holds, or is getting, the document `document`. */
const isHolding = (editor: Editor, document: string): boolean =>
  (Editor.guards.Loading(editor) || Editor.guards.Open(editor) || Editor.guards.Failed(editor)) &&
  editor.document === document;

/**
 * What opening `maybeRoute` does to the editor. The edit route of a document is loaded when the
 * route is new, or when the Model holds nothing for it. Any other route closes the editor, and an
 * unsaved draft is kept in the browser first.
 */
export const editorEntered = (
  editor: Editor,
  account: Account,
  maybeRoute: Option.Option<HostedRoute>,
  isShown: boolean,
): { readonly commands: Commands; readonly editor: Editor } =>
  Option.match(Option.filter(maybeRoute, HostedRoute.guards.Edit), {
    onNone: () => ({
      commands: keptOf(editor),
      editor: Editor.guards.Closed(editor) ? editor : Editor.Closed(),
    }),
    onSome: (route) =>
      Guarded.guards.Allowed(guard(route, account)) &&
      (!isShown || !isHolding(editor, route.params.document))
        ? {
            commands: Array.append(
              keptOf(editor),
              LoadEditor.make({ document: route.params.document, kind: "prd" }),
            ),
            editor: Editor.Loading({ document: route.params.document, kind: "prd" }),
          }
        : { commands: [], editor },
  });

/**
 * Whether opening `wanted` would leave an unsaved draft behind. The editor then asks first and
 * the route stays where it is. When the address has already moved (Back, Forward) it stays moved
 * until the person answers, which keeps the browser's history as it was.
 */
export const askedBeforeLeaving = (
  model: Model,
  hosted: HostedModel,
  wanted: Option.Option<HostedRoute>,
  isAddressMoved: boolean,
): Option.Option<Return> => {
  const editor = hosted.editor;
  return Option.flatMap(
    Option.all({
      current: Option.filter(hosted.maybeRoute, HostedRoute.guards.Edit),
      route: wanted,
    }),
    ({ route }) =>
      Editor.guards.Open(editor) &&
      isUnsaved(editor) &&
      !(HostedRoute.guards.Edit(route) && route.params.document === editor.document)
        ? Option.some({
            model: withEditor(
              model,
              hosted,
              UiStruct.evolve(editor, {
                maybeLeaving: () => Option.some({ isAddressMoved, route }),
              }),
            ),
          })
        : Option.none(),
  );
};

// THE MESSAGES

/**
 * What a Message of the editor does. `open` opens a route as a click on it would, which
 * `update.ts` provides, so this module does not import it. A Message that no longer matches what
 * the editor holds (a late answer, a click on something no longer drawn) leaves the Model as it is.
 */
export const editorUpdated = (
  model: Model,
  hosted: HostedModel,
  fact: EditorMessage,
  open: (model: Model, hosted: HostedModel, route: HostedRoute, isAddressMoved: boolean) => Return,
): Return => {
  const ignored: Return = { model };
  const editor = hosted.editor;
  const inOpen = (step: (open: Open) => Return): Return =>
    Editor.guards.Open(editor) ? step(editor) : ignored;
  const set = (next: Editor, commands: Commands = []): Return => ({
    commands,
    model: withEditor(model, hosted, next),
  });
  return EditorMessage.match(fact, {
    ChangedDraft: ({ text }) =>
      inOpen((current) =>
        current.isSaving || text === current.draft
          ? ignored
          : set(
              UiStruct.evolve(current, {
                draft: () => text,
                isStoreScheduled: () => true,
                maybeError: () => Option.none(),
                maybeSaved: () => Option.none(),
              }),
              current.isStoreScheduled ? [] : [WaitToStoreDraft.make()],
            ),
      ),
    ClickedCopyDraft: () =>
      inOpen((current) => ({ commands: [CopyDraft.make({ text: current.draft })], model })),
    ClickedKind: ({ kind }) =>
      inOpen((current) =>
        !isUnsaved(current) &&
        !current.isSaving &&
        kind !== current.kind &&
        (kind === "prd" || Predicate.isNotNull(current.view.current.spec))
          ? set(
              Editor.Loading({ document: current.document, kind }),
              Array.append(keptOf(current), LoadEditor.make({ document: current.document, kind })),
            )
          : ignored,
      ),
    // The draft is kept in the browser, and the route the person chose opens.
    ClickedLeave: () =>
      inOpen((current) =>
        Option.match(current.maybeLeaving, {
          onNone: () => ignored,
          onSome: ({ isAddressMoved, route }) => {
            const closed = UiStruct.evolve(hosted, { editor: () => Editor.Closed() });
            const next = open(
              UiStruct.evolve(model, { maybeHosted: () => Option.some(closed) }),
              closed,
              route,
              isAddressMoved,
            );
            return {
              commands: Array.appendAll(
                keptOf(current),
                Option.getOrElse(Option.fromUndefinedOr(next.commands), () => []),
              ),
              model: next.model,
            };
          },
        }),
      ),
    ClickedPreview: () =>
      inOpen((current) => set(UiStruct.evolve(current, { isPreview: (shown) => !shown }))),
    ClickedSave: () =>
      inOpen((current) =>
        !current.isSaving &&
        atLeast(current.view.access, "edit") &&
        isUnsaved(current) &&
        Option.isNone(current.maybeStale)
          ? set(
              UiStruct.evolve(current, {
                isSaving: () => true,
                maybeError: () => Option.none(),
                maybeSaved: () => Option.none(),
              }),
              [
                SaveRevision.make({
                  base: current.base,
                  document: current.document,
                  kind: current.kind,
                  markdown: current.draft,
                }),
              ],
            )
          : ignored,
      ),
    // The draft is saved on top of the revision that came first: an overwrite the person chose.
    ClickedSaveOver: () =>
      inOpen((current) =>
        Option.match(current.maybeStale, {
          onNone: () => ignored,
          onSome: ({ current: theirs }) =>
            current.isSaving || !atLeast(current.view.access, "edit")
              ? ignored
              : set(
                  UiStruct.evolve(current, {
                    base: () => theirs.id,
                    isSaving: () => true,
                    maybeError: () => Option.none(),
                  }),
                  [
                    // The draft is now based on their revision, so the browser keeps it under that one.
                    StoreDraft.make({
                      key: draftKeyOf(current.document, current.kind, theirs.id),
                      text: current.draft,
                    }),
                    SaveRevision.make({
                      base: theirs.id,
                      document: current.document,
                      kind: current.kind,
                      markdown: current.draft,
                    }),
                  ],
                ),
        }),
      ),
    ClickedShowTheirs: () =>
      inOpen((current) =>
        set(
          UiStruct.evolve(current, {
            maybeStale: (maybeStale) =>
              Option.map(maybeStale, (stale) =>
                UiStruct.evolve(stale, { isTheirsShown: (shown) => !shown }),
              ),
          }),
        ),
      ),
    // Back or Forward moved the address already: it goes back to the editor's, in the same history entry.
    ClickedStay: () =>
      inOpen((current) =>
        set(
          UiStruct.evolve(current, { maybeLeaving: () => Option.none() }),
          Option.exists(current.maybeLeaving, ({ isAddressMoved }) => isAddressMoved)
            ? Array.map(
                Option.toArray(Option.filter(hosted.maybeRoute, HostedRoute.guards.Edit)),
                (route) => ReplaceUrl.make({ path: pathOfRoute(route) }),
              )
            : [],
        ),
      ),
    CompletedCopyDraft: ({ isCopied }) =>
      inOpen((current) => set(UiStruct.evolve(current, { isDraftCopied: () => isCopied }))),
    CompletedKeepDraft: () => ignored,
    // The browser's copy is brought up to the textarea, or dropped when the text came back to what is saved.
    ElapsedStoreDelay: () =>
      inOpen((current) =>
        current.isStoreScheduled
          ? set(UiStruct.evolve(current, { isStoreScheduled: () => false }), [
              isUnsaved(current)
                ? StoreDraft.make({ key: keyOf(current), text: current.draft })
                : ClearDrafts.make({ keys: [keyOf(current)] }),
            ])
          : ignored,
      ),
    SettledLoad: ({ document, kind, result }) =>
      Editor.guards.Loading(editor) && editor.document === document && editor.kind === kind
        ? Result.match(result, {
            onFailure: (error) => set(Editor.Failed({ document, error })),
            onSuccess: (loaded) => {
              const maybeEdit = Option.filter(hosted.maybeRoute, HostedRoute.guards.Edit);
              return set(
                !Option.exists(
                  maybeEdit,
                  (route) => route.params.workspace === loaded.view.workspaceId,
                )
                  ? Editor.Failed({ document, error: "That PRD is not in this workspace." })
                  : atLeast(loaded.view.access, "edit")
                    ? openedOn(document, loaded)
                    : Editor.Failed({ document, error: "You can read this PRD but not edit it." }),
              );
            },
          })
        : ignored,
    SettledSave: ({ base, document, result }) =>
      inOpen((current) =>
        current.isSaving && current.document === document && current.base === base
          ? Result.match(result, {
              onFailure: (failure) =>
                SaveFailure.match(failure, {
                  Refused: ({ message }) =>
                    set(
                      UiStruct.evolve(current, {
                        isSaving: () => false,
                        maybeError: () => Option.some(message),
                      }),
                    ),
                  // Their revision is shown beside the draft on request, and the draft is untouched.
                  Stale: ({ current: theirs }) =>
                    set(
                      UiStruct.evolve(current, {
                        isSaving: () => false,
                        maybeStale: () => Option.some({ current: theirs, isTheirsShown: false }),
                      }),
                    ),
                }),
              // The text is the server's: it gives every heading its ID, so it can differ from the draft.
              onSuccess: (revision) =>
                set(
                  UiStruct.evolve(current, {
                    base: () => revision.id,
                    draft: () => revision.markdown,
                    isDraftCopied: () => false,
                    isSaving: () => false,
                    loadedBase: () => revision.id,
                    maybeError: () => Option.none(),
                    maybeSaved: () => Option.some(revision.number),
                    maybeStale: () => Option.none(),
                    saved: () => revision.markdown,
                  }),
                  [
                    ClearDrafts.make({
                      keys: Array.dedupe(
                        Array.map([current.loadedBase, base, revision.id], (revisionId) =>
                          draftKeyOf(current.document, current.kind, revisionId),
                        ),
                      ),
                    }),
                  ],
                ),
            })
          : ignored,
      ),
  });
};
