import { DocumentView, RevisionBody } from "@prddd/contract/hosted";
import { it } from "@effect/vitest";
import { HtmlScene } from "@effect/ui/html/testing";
import { Array, Effect, Option, Result, Schema, String, Struct } from "effect";
import { expect } from "vitest";

import { Viewer } from "../../src/app.ts";
import { LoadDocLinks } from "../../src/hosted/docLinksUpdate.ts";
import { LoadThreads } from "../../src/hosted/discussionUpdate.ts";
import { LoadDocument, LoadWorkspace, documentsMessage } from "../../src/hosted/documents.ts";
import { DocumentsMessage } from "../../src/hosted/directory.ts";
import {
  ClearDrafts,
  CopyDraft,
  LoadEditor,
  SaveRevision,
  StoreDraft,
  WaitToStoreDraft,
  editorMessage,
} from "../../src/hosted/editor.ts";
import { EditorMessage, SaveFailure, type Loaded } from "../../src/hosted/editorModel.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { prdTraceOf } from "../../src/hosted/prdTrace.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { init } from "../../src/init.ts";
import { Message, hostedMessage } from "../../src/message.ts";
import { PushUrl, ReplaceUrl } from "../../src/route.ts";
import { update } from "../../src/update.ts";
import { UrlRequest } from "../../src/url.ts";
import { byRole, data, prdScrolledTo, sent, type ViewerSteps } from "../fixtures.ts";
import {
  PERSONAL,
  docLinksLoaded,
  threadsLoaded,
  documentOf,
  inHostedBuild,
  loadedOf,
  meOf,
  signedIn,
  viewOf,
  workspaceLoaded,
} from "./support.ts";

// The markdown editor: its draft, its save, the stale-save banner and the question before a draft is left.

const completed = Message.CompletedNavigation();

const DOC = documentOf("doc_cccccccccccc", "Roadmap");
const BASE = "rev_aaaaaaaaaaaa";
const SPEC = "rev_ssssssssssss";
const MARKDOWN = "# Roadmap\n\n## Goal\n\nShip the first version.\n";
const EDIT_PATH = `/w/${PERSONAL.id}/d/doc_cccccccccccc/edit`;
const READER_PATH = `/w/${PERSONAL.id}/d/doc_cccccccccccc-roadmap`;
const WORKSPACE_PATH = `/w/${PERSONAL.id}`;
const DRAFT_KEY = `${DOC.id}:prd:${BASE}`;

const revisionId = (letter: string) => `rev_${String.repeat(12)(letter)}`;

/** A revision of the document, as `GET /api/documents/:id/revisions/:rev` and a refused save send it. */
const revisionOf = (id: string, number: number, markdown: string, kind: "prd" | "spec" = "prd") =>
  Schema.decodeUnknownSync(RevisionBody)({
    at: "2026-11-04T10:00:00.000Z",
    author: { name: "Grace", principal: { kind: "user", userId: "u_grace" } },
    bytes: markdown.length,
    documentId: DOC.id,
    hash: String.repeat(64)("a"),
    id,
    kind,
    markdown,
    number,
    parent: null,
    restoredFrom: null,
  });

/** The document as `GET /api/documents/:id` answers when it has a spec. */
const withSpec = (view: DocumentView) =>
  Schema.decodeUnknownSync(DocumentView)(
    Struct.assign(Schema.encodeSync(DocumentView)(view), { current: { prd: BASE, spec: SPEC } }),
  );

/** What `LoadEditor` answers with for the PRD at `BASE`. */
const loadedPrd = (
  markdown = MARKDOWN,
  maybeDraft: Option.Option<string> = Option.none(),
  view: DocumentView = viewOf(DOC, markdown),
): Loaded => ({ base: BASE, kind: "prd", markdown, maybeDraft, view });

const settledLoad = (kind: "prd" | "spec", result: Result.Result<Loaded, string>) =>
  editorMessage(EditorMessage.SettledLoad({ document: DOC.id, kind, result }));

const settledSave = (base: string, result: Result.Result<RevisionBody, SaveFailure>) =>
  editorMessage(EditorMessage.SettledSave({ base, document: DOC.id, result }));

const saving = (base: string, markdown: string, kind: "prd" | "spec" = "prd") =>
  SaveRevision.make({ base, document: DOC.id, kind, markdown });

const stale = (number: number, markdown = "Their text.\n", id = revisionId("b")) =>
  Result.fail(SaveFailure.Stale({ current: revisionOf(id, number, markdown) }));

const elapsed = editorMessage(EditorMessage.ElapsedStoreDelay());
const kept = editorMessage(EditorMessage.CompletedKeepDraft());

const TEXT = byRole("textbox", { name: "PRD markdown" });
const THEIRS = byRole("textbox", { name: /^Their version/u });
const SAVE = byRole("button", { name: "Save" });

/** The Commands an update asked for, none when it asked for none. */
const commandsOf = (returned: { readonly commands?: ReadonlyArray<unknown> | undefined }) =>
  Option.getOrElse(Option.fromUndefinedOr(returned.commands), () => []);

/** A click on an anchor of the page, as the address subscription sends it. */
const followed = (path: string) =>
  sent(
    Message.ClickedLink({
      request: UrlRequest.Internal({ url: { hash: "", pathname: path, search: "" } }),
    }),
  );

/** The second between two writes passes, and the browser keeps `text` under `key`. */
const stored =
  (text: string, key = DRAFT_KEY) =>
  (s: ViewerSteps) => {
    s.resolve(WaitToStoreDraft, elapsed);
    s.resolve(StoreDraft.make({ key, text }), kept);
  };

/** How many Commands named `name` wait for an answer. */
const waiting = (s: ViewerSteps, name: string) =>
  Array.length(Array.filter(s.pending, ({ command }) => command.name === name));

/** Ada's workspace is open and lists the document. */
const inWorkspace = (maybeUrl: Option.Option<{ hash: string; pathname: string; search: string }>) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, { maybeUrl });
    s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
    return s;
  });

/** Ada follows the document's Edit link, and the editor opens on `loaded`. */
const editing = (loaded: Loaded = loadedPrd()) =>
  Effect.gen(function* () {
    const s = yield* inWorkspace(Option.none());
    s.resolve(ReplaceUrl.make({ path: WORKSPACE_PATH }), completed);
    s.resolve(
      RememberWorkspace.make({ id: PERSONAL.id }),
      hostedMessage(HostedMessage.CompletedRememberWorkspace()),
    );
    s.resolve(
      LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
      workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([DOC]))),
    );
    s.pipe(followed(EDIT_PATH));
    s.resolve(PushUrl.make({ path: EDIT_PATH }), completed);
    s.resolve(
      RememberWorkspace.make({ id: PERSONAL.id }),
      hostedMessage(HostedMessage.CompletedRememberWorkspace()),
    );
    s.expect(data("loading")).toHaveText("Loading the editor...");
    s.resolve(
      LoadEditor.make({ document: DOC.id, kind: "prd" }),
      settledLoad(loaded.kind, Result.succeed(loaded)),
    );
    return s;
  });

/** The reader opens the PRD the editor was left for. */
const arrivesAtReader = (isWritten: boolean) => (s: ViewerSteps) => {
  if (isWritten) {
    s.resolve(PushUrl.make({ path: READER_PATH }), completed);
  }
  s.resolve(
    RememberWorkspace.make({ id: PERSONAL.id }),
    hostedMessage(HostedMessage.CompletedRememberWorkspace()),
  );
  s.resolve(
    LoadDocument.make({ document: DOC.id }),
    documentsMessage(
      DocumentsMessage.SettledLoadDocument({
        document: DOC.id,
        result: Result.succeed(viewOf(DOC, MARKDOWN)),
      }),
    ),
  );
  s.resolve(LoadDocLinks.make({ document: DOC.id }), docLinksLoaded(DOC.id));
  s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id));
  s.pipe(
    prdScrolledTo(Option.getOrThrow(Array.head(prdTraceOf("Roadmap", MARKDOWN).prd.sections)).id),
  );
};

/** A piece of text to add to the draft. */
const edit = Schema.NonEmptyString;

// OPENING

it.effect("the editor opens on the PRD's markdown in a textarea, and Save waits for a change", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* editing();
      s.expect(data("screen", "edit")).toExist();
      s.expect(TEXT).toHaveValue(MARKDOWN);
      s.expect(SAVE).toBeDisabled();
      s.expect(byRole("link", { name: "Back to the PRD" })).toHaveAttribute("href", READER_PATH);
      // A PRD with no spec has one text to edit.
      s.expect(byRole("group", { name: "Text to edit" })).toBeAbsent();
      s.expect(data("stale")).toBeAbsent();
      s.expect(data("leaving")).toBeAbsent();
    }),
  ),
);

it.effect(
  "the editor opened at its own address loads on sign-in, and a draft the browser kept is the text",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* inWorkspace(Option.some({ hash: "", pathname: EDIT_PATH, search: "" }));
        s.resolve(
          RememberWorkspace.make({ id: PERSONAL.id }),
          hostedMessage(HostedMessage.CompletedRememberWorkspace()),
        );
        const draft = "# Roadmap\n\nHalf a thought.\n";
        s.resolve(
          LoadEditor.make({ document: DOC.id, kind: "prd" }),
          settledLoad("prd", Result.succeed(loadedPrd(MARKDOWN, Option.some(draft)))),
        );
        // A reload keeps the draft, and it has not been saved.
        s.expect(TEXT).toHaveValue(draft);
        s.expect(SAVE).toBeDisabled(false);
      }),
    ),
);

it.effect("a PRD that cannot be edited, is not in the workspace or did not load says why", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const readOnly = yield* editing(
        loadedPrd(MARKDOWN, Option.none(), viewOf(DOC, MARKDOWN, "comment")),
      );
      readOnly.expect(byRole("alert")).toHaveText("You can read this PRD but not edit it.");
      readOnly.expect(TEXT).toBeAbsent();
      readOnly
        .expect(byRole("link", { name: "Back to the PRD" }))
        .toHaveAttribute("href", `/w/${PERSONAL.id}/d/doc_cccccccccccc`);

      const elsewhere = yield* editing(
        loadedPrd(
          MARKDOWN,
          Option.none(),
          viewOf(documentOf(DOC.id, "Roadmap", "w_zzzzzzzzzzzz"), MARKDOWN),
        ),
      );
      elsewhere.expect(byRole("alert")).toHaveText("That PRD is not in this workspace.");
      elsewhere.expect(TEXT).toBeAbsent();

      const failed = yield* inWorkspace(Option.some({ hash: "", pathname: EDIT_PATH, search: "" }));
      failed.resolve(
        RememberWorkspace.make({ id: PERSONAL.id }),
        hostedMessage(HostedMessage.CompletedRememberWorkspace()),
      );
      failed.resolve(
        LoadEditor.make({ document: DOC.id, kind: "prd" }),
        settledLoad("prd", Result.fail("HTTP 500")),
      );
      failed.expect(byRole("alert")).toHaveText("HTTP 500");
      failed.expect(TEXT).toBeAbsent();
    }),
  ),
);

// SAVING

it.effect.prop(
  "saving sends the draft on its base, and the revision it made is the base of the next save",
  [edit, edit],
  ([first, second]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* editing();
        const draft = MARKDOWN + first;
        s.type(TEXT, draft);
        s.pipe(stored(draft));
        s.expect(SAVE).toBeDisabled(false);
        s.click(SAVE);
        // The draft cannot change while it is on its way.
        s.expect(TEXT).toHaveAttribute("readonly");
        s.expect(SAVE).toBeDisabled();
        s.resolve(
          saving(BASE, draft),
          settledSave(BASE, Result.succeed(revisionOf(revisionId("b"), 2, draft))),
        );
        s.resolve(
          ClearDrafts.make({ keys: [DRAFT_KEY, `${DOC.id}:prd:${revisionId("b")}`] }),
          kept,
        );
        s.expect(data("saved")).toHaveText("Saved as revision 2.");
        s.expect(TEXT).toHaveValue(draft);
        s.expect(SAVE).toBeDisabled();

        const next = draft + second;
        s.type(TEXT, next);
        s.expect(data("saved")).toBeAbsent();
        s.pipe(stored(next, `${DOC.id}:prd:${revisionId("b")}`));
        s.click(SAVE);
        s.resolve(
          saving(revisionId("b"), next),
          settledSave(revisionId("b"), Result.succeed(revisionOf(revisionId("c"), 3, next))),
        );
        s.resolve(
          ClearDrafts.make({
            keys: [`${DOC.id}:prd:${revisionId("b")}`, `${DOC.id}:prd:${revisionId("c")}`],
          }),
          kept,
        );
        s.expect(data("saved")).toHaveText("Saved as revision 3.");
      }),
    ),
);

it.effect("the text a save made is the server's, which gives each heading its ID", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* editing();
      s.type(TEXT, "# Roadmap\n\n## Goal\n\nShip it.\n");
      s.pipe(stored("# Roadmap\n\n## Goal\n\nShip it.\n"));
      s.click(SAVE);
      const withIds = "# Roadmap\n\n## Goal {#prd.goal}\n\nShip it.\n";
      s.resolve(
        saving(BASE, "# Roadmap\n\n## Goal\n\nShip it.\n"),
        settledSave(BASE, Result.succeed(revisionOf(revisionId("b"), 2, withIds))),
      );
      s.resolve(ClearDrafts.make({ keys: [DRAFT_KEY, `${DOC.id}:prd:${revisionId("b")}`] }), kept);
      s.expect(TEXT).toHaveValue(withIds);
      s.expect(SAVE).toBeDisabled();
    }),
  ),
);

it.effect("a refused save shows why, keeps the draft, and can be tried again", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* editing();
      const draft = MARKDOWN + "More.\n";
      s.type(TEXT, draft);
      s.pipe(stored(draft));
      s.click(SAVE);
      s.resolve(
        saving(BASE, draft),
        settledSave(
          BASE,
          Result.fail(SaveFailure.Refused({ message: "Revisions are limited to 5 MiB." })),
        ),
      );
      s.expect(data("save-error")).toHaveText("Revisions are limited to 5 MiB.");
      s.expect(TEXT).toHaveValue(draft);
      s.expect(data("stale")).toBeAbsent();
      s.click(SAVE);
      s.expect(data("save-error")).toBeAbsent();
      s.resolve(
        saving(BASE, draft),
        settledSave(BASE, Result.succeed(revisionOf(revisionId("b"), 2, draft))),
      );
      s.resolve(ClearDrafts.make({ keys: [DRAFT_KEY, `${DOC.id}:prd:${revisionId("b")}`] }), kept);
      s.expect(data("saved")).toHaveText("Saved as revision 2.");
    }),
  ),
);

// A STALE SAVE

const revisionNumber = Schema.Int.check(Schema.isBetween({ maximum: 99_999, minimum: 2 }));

it.effect.prop(
  "a save answered with stale-revision shows the banner with the current revision's number, and the draft is unchanged",
  [revisionNumber, edit],
  ([number, added]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* editing();
        const draft = MARKDOWN + added;
        s.type(TEXT, draft);
        s.pipe(stored(draft));
        s.click(SAVE);
        s.resolve(saving(BASE, draft), settledSave(BASE, stale(number)));
        s.expect(data("stale-text")).toHaveText(
          `Someone saved revision ${number} while you were editing. Your draft is still here.`,
        );
        s.expect(TEXT).toHaveValue(draft);
        // The banner's actions replace Save, and nothing is sent again by itself.
        s.expect(SAVE).toBeAbsent();
        s.expect(TEXT).toHaveAttribute("readonly", false);
        expect(waiting(s, "SaveRevision")).toBe(0);
      }),
    ),
);

it.effect(
  "after a stale save the person can read their version, copy the draft, or save over it",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* editing();
        const draft = MARKDOWN + "My change.\n";
        s.type(TEXT, draft);
        s.pipe(stored(draft));
        s.click(SAVE);
        s.resolve(saving(BASE, draft), settledSave(BASE, stale(7, "# Roadmap\n\nTheir change.\n")));

        // Their version opens read-only beside the draft, which stays as it was.
        s.click(byRole("button", { name: "Show their version" }));
        s.expect(THEIRS).toHaveValue("# Roadmap\n\nTheir change.\n");
        s.expect(THEIRS).toHaveAttribute("readonly");
        s.expect(TEXT).toHaveValue(draft);
        s.click(byRole("button", { name: "Hide their version" }));
        s.expect(THEIRS).toBeAbsent();

        // The draft is copied.
        s.click(byRole("button", { name: "Copy my draft" }));
        s.resolve(
          CopyDraft.make({ text: draft }),
          editorMessage(EditorMessage.CompletedCopyDraft({ isCopied: true })),
        );
        s.expect(data("copied")).toHaveText("Copied");

        // Saving over it takes revision 7 as the base: the draft becomes revision 8.
        s.click(byRole("button", { name: "Save over it" }));
        s.expect(byRole("button", { name: "Save over it" })).toBeDisabled();
        s.resolve(StoreDraft.make({ key: `${DOC.id}:prd:${revisionId("b")}`, text: draft }), kept);
        s.resolve(
          saving(revisionId("b"), draft),
          settledSave(revisionId("b"), Result.succeed(revisionOf(revisionId("c"), 8, draft))),
        );
        s.resolve(
          ClearDrafts.make({
            keys: [
              DRAFT_KEY,
              `${DOC.id}:prd:${revisionId("b")}`,
              `${DOC.id}:prd:${revisionId("c")}`,
            ],
          }),
          kept,
        );
        s.expect(data("stale")).toBeAbsent();
        s.expect(data("saved")).toHaveText("Saved as revision 8.");
        s.expect(TEXT).toHaveValue(draft);
      }),
    ),
);

it.effect(
  "a save over it that someone else's save beat again shows their newer revision, and saves over that",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* editing();
        const draft = MARKDOWN + "Mine.\n";
        s.type(TEXT, draft);
        s.pipe(stored(draft));
        s.click(SAVE);
        s.resolve(saving(BASE, draft), settledSave(BASE, stale(7)));
        s.click(byRole("button", { name: "Save over it" }));
        s.resolve(StoreDraft.make({ key: `${DOC.id}:prd:${revisionId("b")}`, text: draft }), kept);
        s.resolve(
          saving(revisionId("b"), draft),
          settledSave(revisionId("b"), stale(8, "Newer.\n", revisionId("c"))),
        );
        s.expect(data("stale-text")).toHaveText(
          "Someone saved revision 8 while you were editing. Your draft is still here.",
        );
        s.expect(TEXT).toHaveValue(draft);
        s.click(byRole("button", { name: "Save over it" }));
        s.resolve(StoreDraft.make({ key: `${DOC.id}:prd:${revisionId("c")}`, text: draft }), kept);
        s.resolve(
          saving(revisionId("c"), draft),
          settledSave(revisionId("c"), Result.fail(SaveFailure.Refused({ message: "No." }))),
        );
        s.expect(data("save-error")).toHaveText("No.");
        s.expect(data("stale-text")).toHaveText(
          "Someone saved revision 8 while you were editing. Your draft is still here.",
        );
      }),
    ),
);

// THE BROWSER'S COPY OF THE DRAFT

const parts = Schema.NonEmptyArray(edit);

it.effect.prop(
  "however much is typed, the draft is written to the browser once a second, and what is written is the latest text",
  [parts, parts],
  ([first, second]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* editing();
        // Each change adds to the text; the draft the browser holds is the last of them.
        const typed = (from: string, added: ReadonlyArray<string>) =>
          Array.reduce(added, from, (text, part) => {
            const next = text + part;
            s.type(TEXT, next);
            s.keepPending(WaitToStoreDraft);
            return next;
          });
        const draft = typed(MARKDOWN, first);
        expect(waiting(s, "WaitToStoreDraft")).toBe(1);
        expect(waiting(s, "StoreDraft")).toBe(0);
        s.pipe(stored(draft));

        // The next change starts the next second.
        const later = typed(draft, second);
        expect(waiting(s, "WaitToStoreDraft")).toBe(1);
        s.pipe(stored(later));
      }),
    ),
);

it.effect(
  "text typed back to what is saved drops the browser's copy, and a saved draft is not written late",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* editing();
        s.type(TEXT, MARKDOWN + "x");
        s.pipe(stored(MARKDOWN + "x"));
        s.type(TEXT, MARKDOWN);
        s.resolve(WaitToStoreDraft, elapsed);
        s.resolve(ClearDrafts.make({ keys: [DRAFT_KEY] }), kept);

        // A save made while the second runs leaves nothing to write after it.
        s.type(TEXT, MARKDOWN + "y");
        s.keepPending(WaitToStoreDraft);
        s.click(SAVE);
        s.resolve(
          saving(BASE, MARKDOWN + "y"),
          settledSave(BASE, Result.succeed(revisionOf(revisionId("b"), 2, MARKDOWN + "y"))),
        );
        s.resolve(
          ClearDrafts.make({ keys: [DRAFT_KEY, `${DOC.id}:prd:${revisionId("b")}`] }),
          kept,
        );
        s.resolve(WaitToStoreDraft, elapsed);
        s.resolve(ClearDrafts.make({ keys: [`${DOC.id}:prd:${revisionId("b")}`] }), kept);
      }),
    ),
);

// PREVIEW

it.effect(
  "Preview renders the draft as the reader does, and the draft is still there when it is toggled off",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* editing();
        const draft = "# Plan\n\nWords to **read**.\n";
        s.type(TEXT, draft);
        s.pipe(stored(draft));
        s.expect(byRole("button", { name: "Preview" })).toHaveAttribute("aria-pressed", "false");
        s.click(byRole("button", { name: "Preview" }));
        s.expect(byRole("button", { name: "Preview" })).toHaveAttribute("aria-pressed", "true");
        s.expect(TEXT).toBeAbsent();
        s.expect(data("preview")).toExist();
        s.expect(byRole("heading", { name: "Plan" })).toExist();
        s.click(byRole("button", { name: "Preview" }));
        s.expect(data("preview")).toBeAbsent();
        s.expect(TEXT).toHaveValue(draft);
      }),
    ),
);

// LEAVING

it.effect("leaving with no unsaved text goes straight on", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* editing();
      s.pipe(followed(READER_PATH));
      s.expect(data("leaving")).toBeAbsent();
      s.pipe(arrivesAtReader(true));
      s.expect(TEXT).toBeAbsent();
    }),
  ),
);

it.effect(
  "leaving with an unsaved draft asks first: Stay keeps it, Leave goes on and the browser keeps the draft",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* editing();
        const draft = MARKDOWN + "Unsaved.\n";
        s.type(TEXT, draft);
        s.pipe(stored(draft));
        s.pipe(followed(READER_PATH));
        s.expect(data("leaving")).toHaveText(/You have unsaved changes\. Leave without saving\?/u);
        s.expect(TEXT).toHaveValue(draft);
        // Nothing moved: no address was written, and no PRD was asked for.
        expect(waiting(s, "PushUrl")).toBe(0);
        expect(waiting(s, "LoadDocument")).toBe(0);

        s.click(byRole("button", { name: "Stay" }));
        s.expect(data("leaving")).toBeAbsent();
        s.expect(TEXT).toHaveValue(draft);

        s.pipe(followed(READER_PATH));
        s.click(byRole("button", { name: "Leave" }));
        s.resolve(StoreDraft.make({ key: DRAFT_KEY, text: draft }), kept);
        s.pipe(arrivesAtReader(true));
        s.expect(TEXT).toBeAbsent();
        s.expect(data("leaving")).toBeAbsent();
      }),
    ),
);

it.effect(
  "Back with an unsaved draft asks first and leaves the address and the history as they are: Stay puts the editor's address back, Leave goes on",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* editing();
        const draft = MARKDOWN + "Unsaved.\n";
        s.type(TEXT, draft);
        s.pipe(stored(draft));
        s.subscription(
          "address",
          Message.ChangedUrl({ url: { hash: "", pathname: WORKSPACE_PATH, search: "" } }),
        );
        s.expect(data("leaving")).toExist();
        s.expect(TEXT).toHaveValue(draft);
        // No entry is pushed: the history is as Back left it.
        expect(waiting(s, "PushUrl")).toBe(0);
        expect(waiting(s, "ReplaceUrl")).toBe(0);

        // Staying writes the editor's address over the one Back moved to.
        s.click(byRole("button", { name: "Stay" }));
        s.resolve(ReplaceUrl.make({ path: EDIT_PATH }), completed);
        s.expect(data("leaving")).toBeAbsent();
        s.expect(TEXT).toHaveValue(draft);

        // Leaving goes on to the list, which the address already shows.
        s.subscription(
          "address",
          Message.ChangedUrl({ url: { hash: "", pathname: WORKSPACE_PATH, search: "" } }),
        );
        s.click(byRole("button", { name: "Leave" }));
        s.resolve(StoreDraft.make({ key: DRAFT_KEY, text: draft }), kept);
        s.resolve(
          RememberWorkspace.make({ id: PERSONAL.id }),
          hostedMessage(HostedMessage.CompletedRememberWorkspace()),
        );
        s.resolve(
          LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
          workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([DOC]))),
        );
        s.expect(data("screen", "workspace")).toExist();
        s.expect(TEXT).toBeAbsent();
      }),
    ),
);

it.effect(
  "text typed back to what is saved is dropped from the browser before the editor is left",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* editing();
        s.type(TEXT, MARKDOWN + "x");
        s.pipe(stored(MARKDOWN + "x"));
        s.type(TEXT, MARKDOWN);
        // The second has not passed, so the browser still holds the typed text.
        s.keepPending(WaitToStoreDraft);
        s.pipe(followed(READER_PATH));
        s.expect(data("leaving")).toBeAbsent();
        s.resolve(ClearDrafts.make({ keys: [DRAFT_KEY] }), kept);
        s.pipe(arrivesAtReader(true));
        // The second ends after the editor is gone, and asks for nothing.
        s.resolve(WaitToStoreDraft, elapsed);
        expect(s.pending).toHaveLength(0);
      }),
    ),
);

// THE SPEC

it.effect(
  "a document with a spec offers both texts, edits the spec on its own base, and asks to save the PRD first",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const view = withSpec(viewOf(DOC, MARKDOWN));
        const s = yield* editing(loadedPrd(MARKDOWN, Option.none(), view));
        s.expect(byRole("group", { name: "Text to edit" })).toExist();
        s.expect(byRole("button", { name: "PRD" })).toHaveAttribute("aria-pressed", "true");
        s.expect(byRole("button", { name: "Spec" })).toHaveAttribute("aria-pressed", "false");

        // An unsaved PRD draft keeps the other text from being opened.
        s.type(TEXT, MARKDOWN + "x");
        s.pipe(stored(MARKDOWN + "x"));
        s.expect(byRole("button", { name: "Spec" })).toBeDisabled();
        s.type(TEXT, MARKDOWN);
        s.resolve(WaitToStoreDraft, elapsed);
        s.resolve(ClearDrafts.make({ keys: [DRAFT_KEY] }), kept);

        s.click(byRole("button", { name: "Spec" }));
        s.resolve(
          LoadEditor.make({ document: DOC.id, kind: "spec" }),
          settledLoad(
            "spec",
            Result.succeed({
              base: SPEC,
              kind: "spec",
              markdown: "# Spec\n",
              maybeDraft: Option.none(),
              view,
            }),
          ),
        );
        s.expect(byRole("textbox", { name: "Spec markdown" })).toHaveValue("# Spec\n");
        s.type(byRole("textbox", { name: "Spec markdown" }), "# Spec\n\nMore.\n");
        s.pipe(stored("# Spec\n\nMore.\n", `${DOC.id}:spec:${SPEC}`));
        s.click(SAVE);
        s.resolve(
          saving(SPEC, "# Spec\n\nMore.\n", "spec"),
          settledSave(
            SPEC,
            Result.succeed(revisionOf(revisionId("d"), 2, "# Spec\n\nMore.\n", "spec")),
          ),
        );
        s.resolve(
          ClearDrafts.make({
            keys: [`${DOC.id}:spec:${SPEC}`, `${DOC.id}:spec:${revisionId("d")}`],
          }),
          kept,
        );
      }),
    ),
);

// WHAT THE EDITOR MUST IGNORE

it.effect.prop(
  "with no editor open, every message of the editor changes nothing and asks for nothing",
  [Schema.String],
  ([text]) =>
    inHostedBuild(
      Effect.sync(() => {
        const model = init().model;
        const messages = Array.appendAll(
          [
            EditorMessage.ChangedDraft({ text }),
            EditorMessage.SettledLoad({
              document: DOC.id,
              kind: "prd",
              result: Result.succeed(loadedPrd(text)),
            }),
          ],
          [
            EditorMessage.ClickedCopyDraft(),
            EditorMessage.ClickedKind({ kind: "spec" }),
            EditorMessage.ClickedLeave(),
            EditorMessage.ClickedPreview(),
            EditorMessage.ClickedSave(),
            EditorMessage.ClickedSaveOver(),
            EditorMessage.ClickedShowTheirs(),
            EditorMessage.ClickedStay(),
            EditorMessage.CompletedCopyDraft({ isCopied: true }),
            EditorMessage.CompletedKeepDraft(),
            EditorMessage.ElapsedStoreDelay(),
            EditorMessage.SettledSave({
              base: BASE,
              document: DOC.id,
              result: Result.succeed(revisionOf(revisionId("b"), 2, text)),
            }),
          ],
        );
        Array.forEach(messages, (message) => {
          const returned = update(model, hostedMessage(HostedMessage.Editor({ message })));
          expect(returned.model).toEqual(model);
          expect(commandsOf(returned)).toEqual([]);
        });
      }),
    ),
);

it.effect(
  "an answer for another document, or another base, is ignored while the editor waits for its own",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* inWorkspace(Option.some({ hash: "", pathname: EDIT_PATH, search: "" }));
        s.resolve(
          RememberWorkspace.make({ id: PERSONAL.id }),
          hostedMessage(HostedMessage.CompletedRememberWorkspace()),
        );
        s.pipe(
          sent(
            editorMessage(
              EditorMessage.SettledLoad({
                document: "doc_zzzzzzzzzzzz",
                kind: "prd",
                result: Result.succeed(loadedPrd("# Other\n")),
              }),
            ),
          ),
        );
        s.expect(data("loading")).toHaveText("Loading the editor...");
        s.resolve(
          LoadEditor.make({ document: DOC.id, kind: "prd" }),
          settledLoad("prd", Result.succeed(loadedPrd())),
        );
        const draft = MARKDOWN + "Mine.\n";
        s.type(TEXT, draft);
        s.pipe(stored(draft));
        s.click(SAVE);
        s.keepPending(saving(BASE, draft));
        s.pipe(
          sent(
            settledSave(
              revisionId("z"),
              Result.succeed(revisionOf(revisionId("b"), 2, "Other.\n")),
            ),
          ),
        );
        // Still waiting for its own answer.
        s.expect(TEXT).toHaveAttribute("readonly");
        s.expect(TEXT).toHaveValue(draft);
        s.expect(data("saved")).toBeAbsent();
        s.resolve(
          saving(BASE, draft),
          settledSave(BASE, Result.succeed(revisionOf(revisionId("b"), 2, draft))),
        );
        s.resolve(
          ClearDrafts.make({ keys: [DRAFT_KEY, `${DOC.id}:prd:${revisionId("b")}`] }),
          kept,
        );
        s.expect(data("saved")).toHaveText("Saved as revision 2.");
      }),
    ),
);
