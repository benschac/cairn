import type { Document, MyWorkspace } from "@prddd/contract/hosted";
import type { Html } from "@effect/ui/html";
import { Array, Option, String } from "effect";

import type { Message } from "../../message.ts";
import {
  Action,
  Directory,
  DocumentsMessage,
  type DocumentsModel,
  type Loaded,
} from "../directory.ts";
import { canRename, documentsMessage, limitText, readerRoute } from "../documents.ts";
import { agentsRoute, membersRoute, pathOfRoute } from "../route.ts";
import { managesMembers } from "../settings.ts";
import { emptyWorkspaceView } from "./emptyView.ts";

const FILTER_FIELD_ID = "document-filter";
const RENAME_FIELD_ID = "document-rename";

/** Where a PRD's markdown downloads from: its current text, as the server names the file. */
export const exportPathOf = (id: string): string => `/api/documents/${id}/export?kind=prd`;

/** Where a workspace's plan and billing are settled, which "Upgrade" goes to. */
export const billingPathOf = (workspace: string): string => `/settings/w/${workspace}/billing`;

const dismissView = (h: Html.H<Message>) =>
  h.button
    .class("btn")
    .attr("type", "button")
    .on("click", documentsMessage(DocumentsMessage.ClickedDismissNotice()))
    .children("Dismiss");

/**
 * What the screen says besides the list: the limit a button found, before any request was sent,
 * with "Upgrade" for an owner of a workspace that bills; the reason a request was refused; or that
 * a PRD is being made.
 */
const noticeView = (
  h: Html.H<Message>,
  workspace: MyWorkspace,
  action: Action,
  maybeLoaded: Option.Option<Loaded>,
) =>
  Action.match(action, {
    Creating: ({ label }) => h.p.attr("role", "status").attr("data-creating", "").children(label),
    Idle: () => null,
    Limited: (limited) =>
      h.div
        .class("panel")
        .attr("role", "status")
        .attr("data-limit-note", limited.dimension)
        .children(
          h.p.attr("data-limit-text", "").children(limitText(limited)),
          workspace.role === "owner" &&
            Option.exists(maybeLoaded, ({ entitlements }) => entitlements.billing === "managed")
            ? h.a.class("btn").attr("href", billingPathOf(workspace.id)).children("Upgrade")
            : null,
          dismissView(h),
        ),
    Refused: ({ message }) =>
      h.div
        .attr("data-refused", "")
        .children(h.p.attr("role", "alert").children(message), dismissView(h)),
    Renaming: () => null,
  });

/** A PRD's new title, asked for in the list. */
const renameFormView = (
  h: Html.H<Message>,
  renaming: Extract<Action, { readonly _tag: "Renaming" }>,
) =>
  h.form
    .class("field")
    .attr("data-rename", renaming.id)
    .on("submit", documentsMessage(DocumentsMessage.SubmittedRename()))
    .children(
      h.label.attr("for", RENAME_FIELD_ID).children("PRD title"),
      h.input
        .id(RENAME_FIELD_ID)
        .attr("type", "text")
        .attr("autocomplete", "off")
        .value(renaming.title)
        .disabled(renaming.isSaving)
        .on("input", ({ value }) =>
          documentsMessage(DocumentsMessage.ChangedRename({ title: value })),
        ),
      h.button.class("btn").attr("type", "submit").disabled(renaming.isSaving).children("Save"),
      h.button
        .class("btn")
        .attr("type", "button")
        .disabled(renaming.isSaving)
        .on("click", documentsMessage(DocumentsMessage.ClickedCancelRename()))
        .children("Cancel"),
      Option.getOrUndefined(
        Option.map(renaming.maybeError, (error) => h.p.attr("role", "alert").children(error)),
      ),
    );

const rowView = (h: Html.H<Message>, workspace: MyWorkspace, action: Action, document: Document) =>
  h.li
    .key(document.id)
    .class("row")
    .attr("data-document", document.id)
    .children(
      Action.guards.Renaming(action) && action.id === document.id
        ? renameFormView(h, action)
        : [
            h.a
              .class("row-title")
              .attr("href", pathOfRoute(readerRoute(workspace.id, document)))
              .children(document.title),
            h.span.attr("data-visibility", document.visibility).children(document.visibility),
            canRename(document, workspace.role)
              ? h.button
                  .class("btn")
                  .attr("type", "button")
                  .attr("aria-label", `Rename ${document.title}`)
                  .on(
                    "click",
                    documentsMessage(DocumentsMessage.ClickedRename({ id: document.id })),
                  )
                  .children("Rename")
              : null,
            h.a
              .class("btn")
              .attr("href", exportPathOf(document.id))
              .attr("download", "")
              .attr("aria-label", `Export ${document.title}`)
              .children("Export"),
          ],
    );

/** The title filter and the two ways to add a PRD. */
const toolbarView = (h: Html.H<Message>, filter: string) =>
  h.div.class("toolbar").children(
    h.div.class("field").children(
      h.label.attr("for", FILTER_FIELD_ID).children("Filter PRDs"),
      h.input
        .id(FILTER_FIELD_ID)
        .attr("type", "search")
        .attr("autocomplete", "off")
        .value(filter)
        .on("input", ({ value }) =>
          documentsMessage(DocumentsMessage.ChangedFilter({ query: value })),
        ),
    ),
    h.button
      .class("btn")
      .attr("type", "button")
      .on("click", documentsMessage(DocumentsMessage.ClickedNewPrd()))
      .children("New PRD"),
    h.button
      .class("btn")
      .attr("type", "button")
      .on("click", documentsMessage(DocumentsMessage.ClickedImport()))
      .children("Import markdown"),
  );

const listedView = (
  h: Html.H<Message>,
  workspace: MyWorkspace,
  documents: DocumentsModel,
  loaded: Loaded,
) =>
  Array.match(loaded.documents, {
    onEmpty: () =>
      String.isEmpty(documents.filter)
        ? emptyWorkspaceView(h)
        : [
            toolbarView(h, documents.filter),
            h.p
              .attr("role", "status")
              .attr("data-no-match", "")
              .children(`No PRD's title has "${documents.filter}" in it.`),
          ],
    onNonEmpty: (listed) => [
      toolbarView(h, documents.filter),
      h.ul
        .attr("data-documents", "")
        .children(
          Array.map(listed, (document) => rowView(h, workspace, documents.action, document)),
        ),
    ],
  });

/**
 * The PRD list of a workspace the person belongs to: the title filter, "New PRD" and "Import
 * markdown", each PRD with its rename and export, and the empty state of a workspace that has
 * none. A button whose action would not fit the plan opens a note that names the limit.
 */
export const documentListView = (
  h: Html.H<Message>,
  workspace: MyWorkspace,
  documents: DocumentsModel,
) => {
  const maybeLoaded = Option.map(
    Option.liftPredicate(documents.directory, Directory.guards.Listed),
    ({ loaded }) => loaded,
  );
  return h.section
    .class("hosted-screen")
    .attr("data-screen", "workspace")
    .children(
      h.h2.children(workspace.name),
      h.nav
        .attr("aria-label", "Workspace settings")
        .attr("data-workspace-settings", "")
        .children(
          managesMembers(workspace)
            ? h.a.attr("href", pathOfRoute(membersRoute(workspace.id))).children("Members")
            : null,
          h.a.attr("href", pathOfRoute(agentsRoute(workspace.id))).children("Agents"),
        ),
      noticeView(h, workspace, documents.action, maybeLoaded),
      Directory.match(documents.directory, {
        Failed: ({ error }) =>
          h.p.attr("role", "alert").children(`The PRDs did not load: ${error}`),
        Idle: () => null,
        Listed: ({ loaded }) => listedView(h, workspace, documents, loaded),
        Loading: () =>
          h.p.attr("role", "status").attr("data-loading", "").children("Loading the PRDs..."),
      }),
    );
};
