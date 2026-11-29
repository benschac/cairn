import { atLeast, type RevisionKind } from "@cairn/contract/hosted";
import type { Html } from "@effect/ui/html";
import { Array, Option, Predicate } from "effect";

import { renderMarkdown } from "../../markdown.ts";
import type { Message } from "../../message.ts";
import { readerRoute } from "../documents.ts";
import { editorMessage } from "../editor.ts";
import { Editor, EditorMessage, isUnsaved, type Stale } from "../editorModel.ts";
import type { HostedModel } from "../model.ts";
import { HostedRoute, pathOfRoute } from "../route.ts";
import { savedByView } from "./liveView.ts";

const TEXT_FIELD_ID = "editor-text";
const THEIRS_FIELD_ID = "editor-theirs";

/** What the editor calls each text it can edit. */
const KINDS: Record<RevisionKind, string> = { prd: "PRD", spec: "Spec" };

/** The texts a document can have, in the order the toggle lists them. */
const KIND_ORDER: ReadonlyArray<RevisionKind> = ["prd", "spec"];

type Open = Extract<Editor, { readonly _tag: "Open" }>;

/** A button that sends one of the editor's Messages. */
const actionView = (h: Html.H<Message>, label: string, message: EditorMessage) =>
  h.button.class("btn").attr("type", "button").on("click", editorMessage(message)).children(label);

/**
 * Someone else saved first. The banner says which revision, and offers their text beside the
 * draft, a copy of the draft, and a save on top of their revision. The draft is not touched.
 */
const staleView = (h: Html.H<Message>, open: Open, stale: Stale) =>
  h.div
    .class("panel")
    .attr("role", "alert")
    .attr("data-stale", "")
    .children(
      h.p
        .attr("data-stale-text", "")
        .children(
          `Someone saved revision ${stale.current.number} while you were editing. Your draft is still here.`,
        ),
      actionView(
        h,
        stale.isTheirsShown ? "Hide their version" : "Show their version",
        EditorMessage.ClickedShowTheirs(),
      ),
      actionView(h, "Copy my draft", EditorMessage.ClickedCopyDraft()),
      open.isDraftCopied
        ? h.span.attr("role", "status").attr("data-copied", "").children("Copied")
        : null,
      h.button
        .class("btn")
        .attr("type", "button")
        .disabled(open.isSaving || !atLeast(open.view.access, "edit"))
        .on("click", editorMessage(EditorMessage.ClickedSaveOver()))
        .children("Save over it"),
    );

/** What the editor says once the person can read the PRD but no longer edit it: the draft stays. */
const NO_EDIT_TEXT = "You can no longer edit this PRD. Your draft is still here.";

/** The question asked before a screen is left with a draft nobody saved. */
const leavingView = (h: Html.H<Message>) =>
  h.div
    .class("panel")
    .attr("role", "alert")
    .attr("data-leaving", "")
    .children(
      h.p.children("You have unsaved changes. Leave without saving?"),
      actionView(h, "Stay", EditorMessage.ClickedStay()),
      actionView(h, "Leave", EditorMessage.ClickedLeave()),
    );

/** The draft: a monospace textarea, or the markdown as the reader would draw it. */
const draftView = (h: Html.H<Message>, open: Open) =>
  open.isPreview
    ? h.div.class("editor-pane").attr("data-preview", "").children(renderMarkdown(open.draft, h))
    : h.div.class("editor-pane").children(
        h.label.attr("for", TEXT_FIELD_ID).children(`${KINDS[open.kind]} markdown`),
        h.textarea
          .id(TEXT_FIELD_ID)
          .class("editor-text")
          .attr("spellcheck", "false")
          .attr("readonly", open.isSaving ? "" : undefined)
          .value(open.draft)
          .on("input", ({ value }) => editorMessage(EditorMessage.ChangedDraft({ text: value }))),
      );

/** Their revision, read-only, beside the draft. */
const theirsView = (h: Html.H<Message>, stale: Stale) =>
  h.div
    .class("editor-pane")
    .attr("data-theirs", "")
    .children(
      h.label
        .attr("for", THEIRS_FIELD_ID)
        .children(`Their version, revision ${stale.current.number}`),
      h.textarea
        .id(THEIRS_FIELD_ID)
        .class("editor-text")
        .attr("readonly", "")
        .attr("spellcheck", "false")
        .value(stale.current.markdown),
    );

/** The PRD's reader, which "Back to the PRD" goes to. */
const readerPathOf = (
  workspace: string,
  document: { readonly id: string; readonly title: string },
) => pathOfRoute(readerRoute(workspace, document));

const openView = (h: Html.H<Message>, open: Open) =>
  h.div.attr("data-editor", open.kind).children(
    h.div
      .class("document-bar")
      .attr("data-editor-bar", "")
      .children(
        h.h2.children(open.view.title),
        // Only a document that has a spec can edit it, and a draft is saved or left first.
        Predicate.isNotNull(open.view.current.spec)
          ? h.div
              .attr("role", "group")
              .attr("aria-label", "Text to edit")
              .children(
                Array.map(KIND_ORDER, (kind) =>
                  h.button
                    .key(kind)
                    .class("btn")
                    .attr("type", "button")
                    .attr("aria-pressed", kind === open.kind ? "true" : "false")
                    .disabled(isUnsaved(open) || open.isSaving)
                    .on("click", editorMessage(EditorMessage.ClickedKind({ kind })))
                    .children(KINDS[kind]),
                ),
              )
          : null,
        h.button
          .class("btn")
          .attr("type", "button")
          .attr("aria-pressed", open.isPreview ? "true" : "false")
          .on("click", editorMessage(EditorMessage.ClickedPreview()))
          .children("Preview"),
        Option.isNone(open.maybeStale)
          ? h.button
              .class("btn")
              .attr("type", "button")
              .disabled(!isUnsaved(open) || open.isSaving || !atLeast(open.view.access, "edit"))
              .on("click", editorMessage(EditorMessage.ClickedSave()))
              .children("Save")
          : null,
        h.a
          .class("btn")
          .attr("href", readerPathOf(open.view.workspaceId, open.view))
          .children("Back to the PRD"),
      ),
    Option.isSome(open.maybeLeaving) ? leavingView(h) : null,
    // Read from the access the room last said, so typing cannot clear it while the write is off.
    atLeast(open.view.access, "edit")
      ? null
      : h.p.attr("role", "alert").attr("data-no-edit", "").children(NO_EDIT_TEXT),
    Option.getOrUndefined(Option.map(open.maybeStale, (stale) => staleView(h, open, stale))),
    Option.getOrUndefined(
      Option.map(open.maybeError, (error) =>
        h.p.attr("role", "alert").attr("data-save-error", "").children(error),
      ),
    ),
    Option.getOrUndefined(
      Option.map(open.maybeSaved, (number) =>
        h.p.attr("role", "status").attr("data-saved", "").children(`Saved as revision ${number}.`),
      ),
    ),
    h.div.class("editor-panes").children(
      draftView(h, open),
      Option.getOrUndefined(
        Option.map(
          Option.filter(open.maybeStale, ({ isTheirsShown }) => isTheirsShown),
          (stale) => theirsView(h, stale),
        ),
      ),
    ),
  );

/**
 * The editor screen: the PRD's markdown (or the spec's) in a textarea with a "Preview" toggle,
 * "Save", and, when someone else saved first, the banner that keeps the draft.
 */
export const editorScreenView = (h: Html.H<Message>, hosted: HostedModel) =>
  h.section
    .class("hosted-screen")
    .attr("data-screen", "edit")
    .children(
      savedByView(h, hosted),
      Editor.match(hosted.editor, {
        Closed: () => null,
        Failed: ({ document, error }) => [
          h.p.attr("role", "alert").children(error),
          Option.getOrUndefined(
            Option.map(Option.filter(hosted.maybeRoute, HostedRoute.guards.Edit), ({ params }) =>
              h.a
                .class("btn")
                .attr(
                  "href",
                  pathOfRoute(
                    HostedRoute.Reader({
                      params: { "*": "", document, workspace: params.workspace },
                    }),
                  ),
                )
                .children("Back to the PRD"),
            ),
          ),
        ],
        Loading: () =>
          h.p.attr("role", "status").attr("data-loading", "").children("Loading the editor..."),
        Open: (open) => openView(h, open),
      }),
    );
