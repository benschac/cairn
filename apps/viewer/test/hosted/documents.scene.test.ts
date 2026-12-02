import { it } from "@effect/vitest";
import { expect, vi } from "vitest";
import { HtmlFiles } from "@effect/ui/html";
import { HtmlScene } from "@effect/ui/html/testing";
import { Array, Effect, Option, Result, Schema, Struct } from "effect";
import { FetchHttpClient } from "effect/http";

import { Viewer } from "../../src/app.ts";
import { IMPORT_LIMIT, importMarkdown } from "../../src/hosted/api.ts";
import { DocumentsMessage } from "../../src/hosted/directory.ts";
import {
  CopyConnect,
  CreateDocument,
  ImportDocument,
  LoadDocument,
  LoadWorkspace,
  RenameDocument,
  documentsMessage,
} from "../../src/hosted/documents.ts";
import { LoadDocLinks } from "../../src/hosted/docLinksUpdate.ts";
import { LoadThreads } from "../../src/hosted/discussionUpdate.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { prdTraceOf } from "../../src/hosted/prdTrace.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { init } from "../../src/init.ts";
import { Message, hostedMessage } from "../../src/message.ts";
import { PushUrl, ReplaceUrl } from "../../src/route.ts";
import { update } from "../../src/update.ts";
import { UrlRequest, urlFromString } from "../../src/url.ts";
import { byRole, data, prdScrolledTo, sent, viewerProps, type ViewerSteps } from "../fixtures.ts";
import {
  FREE_LIMITS,
  PERSONAL,
  docLinksLoaded,
  threadsLoaded,
  documentOf,
  entitlementsOf,
  inHostedBuild,
  loadedOf,
  meOf,
  signedIn,
  viewOf,
  workspaceLoaded,
} from "./support.ts";

const completed = Message.CompletedNavigation();

const ROADMAP = documentOf("doc_cccccccccccc", "Roadmap");
const MARKDOWN = "# Roadmap\n\n## Goal\n\nShip the first version.\n";
const ROADMAP_PATH = `/w/${PERSONAL.id}/d/doc_cccccccccccc-roadmap`;

/** The browser stored the workspace a person opened. */
const remembered = (id: string) => (s: ViewerSteps) =>
  s.resolve(
    RememberWorkspace.make({ id }),
    hostedMessage(HostedMessage.CompletedRememberWorkspace()),
  );

/** Ada signs in to her personal workspace, which answers with `loaded`. */
const inWorkspace = (loaded: ReturnType<typeof loadedOf>, me = meOf([PERSONAL])) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, viewerProps);
    s.resolve(LoadMe, signedIn(me));
    s.resolve(ReplaceUrl.make({ path: `/w/${PERSONAL.id}` }), completed);
    s.pipe(remembered(PERSONAL.id));
    s.resolve(
      LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
      workspaceLoaded(PERSONAL.id, Result.succeed(loaded)),
    );
    return s;
  });

/** A click on an anchor of the page, as the address subscription sends it. */
const followed = (path: string) =>
  sent(
    Message.ClickedLink({
      request: UrlRequest.Internal({ url: { hash: "", pathname: path, search: "" } }),
    }),
  );

const settledDocument = (
  document: string,
  result: Parameters<typeof DocumentsMessage.SettledLoadDocument>[0]["result"],
) => documentsMessage(DocumentsMessage.SettledLoadDocument({ document, result }));

/** The Commands an update asked for, none when it asked for none. */
const commandsOf = (returned: { readonly commands?: ReadonlyArray<unknown> | undefined }) =>
  Option.getOrElse(Option.fromUndefinedOr(returned.commands), () => []);

const markdownFile = (name: string, text: string) =>
  new File([text], name, { type: "text/markdown" });

// THE EMPTY WORKSPACE

it.effect(
  "signing up with no workspace content shows the empty state, with both ways to start and the getting started page",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* inWorkspace(loadedOf([]));
        s.expect(data("empty", "workspace")).toExist();
        s.expect(byRole("button", { name: "Write a PRD" })).toExist();
        s.expect(byRole("button", { name: "Import markdown" })).toExist();
        s.expect(byRole("link", { name: "Read the getting started page" })).toHaveAttribute(
          "href",
          "/docs/getting-started/",
        );
        // Nothing to filter or list yet.
        s.expect(byRole("searchbox", { name: "Filter PRDs" })).toBeAbsent();
        s.expect(data("documents")).toBeAbsent();
      }),
    ),
);

it.effect("while the PRDs load the screen says so, and a failed load says why", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, viewerProps);
      s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
      s.resolve(ReplaceUrl.make({ path: `/w/${PERSONAL.id}` }), completed);
      s.pipe(remembered(PERSONAL.id));
      s.expect(data("loading")).toHaveText("Loading the PRDs...");
      s.resolve(
        LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
        workspaceLoaded(PERSONAL.id, Result.fail("HTTP 500")),
      );
      s.expect(byRole("alert")).toHaveText("The PRDs did not load: HTTP 500");
      s.expect(data("empty", "workspace")).toBeAbsent();
    }),
  ),
);

// IMPORTING, RENAMING, OPENING AND EXPORTING

it.effect(
  "importing Roadmap adds it to the list, and it can be renamed, exported and opened with no spec or stacks pane",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* inWorkspace(loadedOf([]));
        s.click(byRole("button", { name: "Import markdown" }));
        // The picker opens: nothing is sent before a file is chosen.
        const file = markdownFile("roadmap.md", MARKDOWN);
        s.resolve(HtmlFiles.Pick, { files: [file], opened: true });
        s.expectExact(ImportDocument.make({ file, workspace: PERSONAL.id }));
        s.expect(data("creating")).toHaveText("Importing roadmap.md...");
        s.resolve(
          ImportDocument.make({ file, workspace: PERSONAL.id }),
          documentsMessage(
            DocumentsMessage.SettledImport({
              result: Result.succeed(ROADMAP),
              workspace: PERSONAL.id,
            }),
          ),
        );
        s.expect(data("creating")).toBeAbsent();
        // The list shows it at once, and asks the server again.
        s.expect(data("document", ROADMAP.id)).toHaveText(/Roadmap/u);
        s.expect(data("empty", "workspace")).toBeAbsent();
        s.resolve(
          LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
          workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([ROADMAP]))),
        );

        // It is renamed.
        s.click(byRole("button", { name: "Rename Roadmap" }));
        s.type(byRole("textbox", { name: "PRD title" }), " Plan of record ");
        s.click(byRole("button", { name: "Save" }));
        const renaming = RenameDocument.make({ id: ROADMAP.id, title: "Plan of record" });
        s.expectExact(renaming);
        s.expect(byRole("textbox", { name: "PRD title" })).toHaveAttribute("disabled");
        const renamed = documentOf(ROADMAP.id, "Plan of record");
        s.resolve(
          renaming,
          documentsMessage(
            DocumentsMessage.SettledRename({ id: ROADMAP.id, result: Result.succeed(renamed) }),
          ),
        );
        s.expect(byRole("textbox", { name: "PRD title" })).toBeAbsent();
        s.resolve(
          LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
          workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([renamed]))),
        );
        s.expect(byRole("link", { name: "Plan of record" })).toHaveAttribute(
          "href",
          `/w/${PERSONAL.id}/d/doc_cccccccccccc-plan-of-record`,
        );
        s.expect(byRole("link", { name: "Roadmap" })).toBeAbsent();

        // Export is a download of the server's file.
        s.expect(byRole("link", { name: "Export Plan of record" })).toHaveAttribute(
          "href",
          `/api/documents/${ROADMAP.id}/export?kind=prd`,
        );
        s.expect(byRole("link", { name: "Export Plan of record" })).toHaveAttribute("download");

        // It is opened, and the reader shows the PRD alone.
        s.pipe(followed(`/w/${PERSONAL.id}/d/doc_cccccccccccc-plan-of-record`));
        s.resolve(
          PushUrl.make({ path: `/w/${PERSONAL.id}/d/doc_cccccccccccc-plan-of-record` }),
          completed,
        );
        s.pipe(remembered(PERSONAL.id));
        s.expect(data("loading")).toHaveText("Loading the PRD...");
        s.resolve(
          LoadDocument.make({ document: ROADMAP.id }),
          settledDocument(ROADMAP.id, Result.succeed(viewOf(renamed, MARKDOWN))),
        );
        s.resolve(LoadDocLinks.make({ document: ROADMAP.id }), docLinksLoaded(ROADMAP.id));
        s.resolve(LoadThreads.make({ document: ROADMAP.id }), threadsLoaded(ROADMAP.id));
        s.pipe(
          prdScrolledTo(
            Option.getOrThrow(Array.head(prdTraceOf("Roadmap", MARKDOWN).prd.sections)).id,
          ),
        );
        s.expect(data("reader")).toExist();
        s.expect(byRole("region", { name: "PRD" })).toExist();
        s.expect(byRole("region", { name: "Spec" })).toBeAbsent();
        s.expect(data("stacks-summary")).toBeAbsent();
        s.expect(data("status-line")).toBeAbsent();
        s.expect(byRole("heading", { name: "Connect implementation" })).toExist();
        s.expect(data("connect-command")).toHaveText(
          `prd connect /w/${PERSONAL.id}/d/doc_cccccccccccc-plan-of-record`,
        );
        // The entry points of the screens that come after this one are where the section puts them.
        s.expect(byRole("link", { name: "Edit" })).toHaveAttribute(
          "href",
          `/w/${PERSONAL.id}/d/doc_cccccccccccc/edit`,
        );
        s.expect(byRole("link", { name: "History" })).toHaveAttribute(
          "href",
          `/w/${PERSONAL.id}/d/doc_cccccccccccc/history`,
        );
        s.expect(byRole("link", { name: "Export" })).toHaveAttribute("download");
      }),
    ),
);

// THE LIMIT NOTES

const count = Schema.Int.check(Schema.isBetween({ maximum: 40, minimum: 0 }));
const dimension = Schema.Literals(["prds", "privatePrds"]);
const NOUNS = { prds: "PRDs", privatePrds: "private PRDs" } as const;

/** The plan's limits with `dimension` set to `allowed` and the other dimension unlimited. */
const limitedOn = (which: "prds" | "privatePrds", allowed: number): typeof FREE_LIMITS => ({
  ...FREE_LIMITS,
  prds: which === "prds" ? allowed : null,
  privatePrds: which === "privatePrds" ? allowed : null,
});

const usageOn = (which: "prds" | "privatePrds", used: number) =>
  which === "prds" ? { prds: used } : { privatePrds: used };

const withListed = (which: "prds" | "privatePrds", allowed: number, used: number, role = "owner") =>
  inWorkspace(
    loadedOf(
      [ROADMAP],
      entitlementsOf(usageOn(which, used), { limits: limitedOn(which, allowed) }),
    ),
    meOf([Struct.assign(PERSONAL, { role })]),
  );

it.effect.prop(
  "when the next PRD would not fit, New PRD and Import markdown open a note naming the limit, and send nothing",
  [dimension, count, count],
  ([which, allowed, over]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const used = allowed + over;
        const s = yield* withListed(which, allowed, used);
        const note = `This workspace has ${used} of ${allowed} ${NOUNS[which]} on Free.`;
        s.click(byRole("button", { name: "New PRD" }));
        s.expect(data("limit-text")).toHaveText(note);
        s.expect(byRole("link", { name: "Upgrade" })).toHaveAttribute(
          "href",
          `/settings/w/${PERSONAL.id}/billing`,
        );
        s.click(byRole("button", { name: "Dismiss" }));
        s.expect(data("limit-note")).toBeAbsent();
        // The same note for the import, with no picker opened: a Command left pending fails the test.
        s.click(byRole("button", { name: "Import markdown" }));
        s.expect(data("limit-text")).toHaveText(note);
        s.expect(data("creating")).toBeAbsent();
      }),
    ),
);

it.effect.prop(
  "while the next PRD still fits, New PRD asks for it and no note opens",
  [dimension, count, Schema.Int.check(Schema.isBetween({ maximum: 40, minimum: 1 }))],
  ([which, used, room]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* withListed(which, used + room, used);
        s.click(byRole("button", { name: "New PRD" }));
        s.expectExact(CreateDocument.make({ workspace: PERSONAL.id }));
        s.expect(data("limit-note")).toBeAbsent();
        s.expect(data("creating")).toHaveText("Creating the PRD...");
        s.resolve(
          CreateDocument.make({ workspace: PERSONAL.id }),
          documentsMessage(
            DocumentsMessage.SettledCreate({
              result: Result.fail("Name is taken."),
              workspace: PERSONAL.id,
            }),
          ),
        );
        s.expect(byRole("alert")).toHaveText("Name is taken.");
      }),
    ),
);

it.effect("a member sees the note without Upgrade, and so does an owner where billing is off", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* withListed("prds", 3, 3, "member");
      s.click(byRole("button", { name: "New PRD" }));
      s.expect(data("limit-text")).toHaveText("This workspace has 3 of 3 PRDs on Free.");
      s.expect(byRole("link", { name: "Upgrade" })).toBeAbsent();

      const t = yield* inWorkspace(
        loadedOf([ROADMAP], entitlementsOf({ prds: 3 }, { billing: "off" })),
      );
      t.click(byRole("button", { name: "New PRD" }));
      t.expect(data("limit-note", "prds")).toExist();
      t.expect(byRole("link", { name: "Upgrade" })).toBeAbsent();
    }),
  ),
);

it.effect("a PRD that goes over the limit of the plan is told at the next click", () =>
  inHostedBuild(
    Effect.gen(function* () {
      // Two of three private PRDs, and an import makes the third.
      const s = yield* withListed("privatePrds", 3, 2);
      s.click(byRole("button", { name: "Import markdown" }));
      const file = markdownFile("a.md", "# A\n");
      s.resolve(HtmlFiles.Pick, { files: [file], opened: true });
      s.resolve(
        ImportDocument.make({ file, workspace: PERSONAL.id }),
        documentsMessage(
          DocumentsMessage.SettledImport({
            result: Result.succeed(documentOf("doc_dddddddddddd", "A")),
            workspace: PERSONAL.id,
          }),
        ),
      );
      // The import is counted before the server is asked again.
      s.keepPending(LoadWorkspace);
      s.click(byRole("button", { name: "New PRD" }));
      s.expect(data("limit-text")).toHaveText("This workspace has 3 of 3 private PRDs on Free.");
      // The server's answer, when it comes, is what the list holds.
      s.resolve(
        LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
        workspaceLoaded(
          PERSONAL.id,
          Result.succeed(
            loadedOf(
              [ROADMAP],
              entitlementsOf({ privatePrds: 3 }, { limits: limitedOn("privatePrds", 3) }),
            ),
          ),
        ),
      );
    }),
  ),
);

// A REFUSED IMPORT

it.effect("an import the server refuses shows its reason and adds nothing to the list", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* inWorkspace(loadedOf([ROADMAP]));
      s.click(byRole("button", { name: "Import markdown" }));
      const file = markdownFile("big.md", "# Big\n");
      s.resolve(HtmlFiles.Pick, { files: [file], opened: true });
      s.resolve(
        ImportDocument.make({ file, workspace: PERSONAL.id }),
        documentsMessage(
          DocumentsMessage.SettledImport({
            result: Result.fail("This workspace has 3 of 3 PRDs on Free."),
            workspace: PERSONAL.id,
          }),
        ),
      );
      s.expect(byRole("alert")).toHaveText("This workspace has 3 of 3 PRDs on Free.");
      s.expect(data("document")).toHaveCount(1);
      s.click(byRole("button", { name: "Dismiss" }));
      s.expect(byRole("alert")).toBeAbsent();
    }),
  ),
);

it.effect("a file over 5 MiB or not UTF-8 is refused before any request, with the reason", () =>
  Effect.gen(function* () {
    const requests = vi.fn<() => Promise<Response>>(() =>
      Promise.resolve(new Response("{}", { status: 200 })),
    );
    vi.stubGlobal("fetch", requests);
    const big = new File([new Uint8Array(IMPORT_LIMIT + 1)], "big.md");
    const binary = new File([new Uint8Array([0xc3, 0x28])], "binary.md");
    const refusals = yield* Effect.forEach([big, binary], (file) =>
      Effect.flip(importMarkdown(PERSONAL.id, file)).pipe(Effect.provide(FetchHttpClient.layer)),
    );
    expect(refusals).toEqual(["big.md is larger than 5 MiB.", "binary.md is not UTF-8 text."]);
    expect(requests).not.toHaveBeenCalled();
  }).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals()))),
);

// THE READER OF A PRD WITH NO PLAN

it.effect("New PRD opens the PRD it made, and Back to the list asks for the PRDs again", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* inWorkspace(loadedOf([ROADMAP]));
      s.click(byRole("button", { name: "New PRD" }));
      const made = documentOf("doc_eeeeeeeeeeee", "Untitled PRD");
      s.resolve(
        CreateDocument.make({ workspace: PERSONAL.id }),
        documentsMessage(
          DocumentsMessage.SettledCreate({ result: Result.succeed(made), workspace: PERSONAL.id }),
        ),
      );
      const path = `/w/${PERSONAL.id}/d/doc_eeeeeeeeeeee-untitled-prd`;
      s.resolve(PushUrl.make({ path }), completed);
      s.pipe(remembered(PERSONAL.id));
      s.resolve(
        LoadDocument.make({ document: made.id }),
        settledDocument(made.id, Result.succeed(viewOf(made, "# Untitled PRD\n"))),
      );
      s.resolve(LoadDocLinks.make({ document: made.id }), docLinksLoaded(made.id));
      s.resolve(LoadThreads.make({ document: made.id }), threadsLoaded(made.id));
      s.pipe(prdScrolledTo("prd.untitled-prd"));
      s.expect(byRole("heading", { name: "Connect implementation" })).toExist();
      s.subscription(
        "address",
        Message.ChangedUrl({ url: { hash: "", pathname: `/w/${PERSONAL.id}`, search: "" } }),
      );
      s.pipe(remembered(PERSONAL.id));
      s.resolve(
        LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
        workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([made, ROADMAP]))),
      );
      s.expect(data("document")).toHaveCount(2);
    }),
  ),
);

const openedReader = (path: string, view: ReturnType<typeof viewOf>, isLinked = true) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, {
      maybeUrl: urlFromString(`https://prddd.test${path}`),
    });
    s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
    s.pipe(remembered(PERSONAL.id));
    s.resolve(
      LoadDocument.make({ document: view.id }),
      settledDocument(view.id, Result.succeed(view)),
    );
    if (isLinked) {
      s.resolve(LoadDocLinks.make({ document: view.id }), docLinksLoaded(view.id));
      s.resolve(LoadThreads.make({ document: view.id }), threadsLoaded(view.id));
    }
    return s;
  });

it.effect("the reader names the connect command with the page's address, and copies it", () =>
  inHostedBuild(
    Effect.gen(function* () {
      vi.stubGlobal("location", new URL("https://prddd.test/"));
      const s = yield* openedReader(ROADMAP_PATH, viewOf(ROADMAP, MARKDOWN));
      s.pipe(prdScrolledTo("prd.roadmap"));
      const command = `prd connect https://prddd.test${ROADMAP_PATH}`;
      s.expect(data("connect-command")).toHaveText(command);
      s.expect(byRole("link", { name: "How connecting works" })).toHaveAttribute(
        "href",
        "/docs/hosted-getting-started/",
      );
      s.click(byRole("button", { name: "Copy command" }));
      s.resolve(
        CopyConnect.make({ command }),
        documentsMessage(DocumentsMessage.CompletedCopyConnect({ isCopied: true })),
      );
      s.expect(byRole("button", { name: "Copied" })).toExist();
    }),
  ),
);

it.effect("the reader shows no plan: no spec or stacks pane, no status line, no progress", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* openedReader(ROADMAP_PATH, viewOf(ROADMAP, MARKDOWN));
      s.pipe(prdScrolledTo("prd.roadmap"));
      s.expect(byRole("region", { name: "PRD" })).toExist();
      s.expect(byRole("region", { name: "Spec" })).toBeAbsent();
      s.expect(data("stacks-summary")).toBeAbsent();
      s.expect(data("status-line")).toBeAbsent();
      s.expect(data("plan-count")).toBeAbsent();
      s.expect(byRole("meter")).toBeAbsent();
      s.expect(data("section", "prd.goal")).toExist();
      // Someone with read access cannot edit: Edit is not offered.
    }),
  ),
);

it.effect("a reader with only read access is not offered Edit", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* openedReader(ROADMAP_PATH, viewOf(ROADMAP, MARKDOWN, "read"));
      s.pipe(prdScrolledTo("prd.roadmap"));
      s.expect(byRole("link", { name: "Edit" })).toBeAbsent();
      s.expect(byRole("link", { name: "History" })).toExist();
      s.expect(byRole("link", { name: "Export" })).toExist();
    }),
  ),
);

it.effect(
  "a PRD with no heading, or text before its first heading, is shown whole under its title",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* openedReader(
          ROADMAP_PATH,
          viewOf(ROADMAP, "Just a paragraph.\n\n## Goal\n\nShip it.\n"),
        );
        s.pipe(prdScrolledTo("prd.roadmap"));
        s.expect(byRole("region", { name: "PRD" })).toHaveText(/Just a paragraph\./u);
        s.expect(byRole("region", { name: "PRD" })).toHaveText(/Ship it\./u);
      }),
    ),
);

it.effect("the PRD pane's own controls work on a hosted PRD: Collapse all folds the sections", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* openedReader(ROADMAP_PATH, viewOf(ROADMAP, MARKDOWN));
      s.pipe(prdScrolledTo("prd.roadmap"));
      s.expect(byRole("button", { name: "Collapse all" })).toExist();
      s.click(byRole("button", { name: "Collapse all" }));
      s.expect(byRole("button", { name: "Expand all" })).toExist();
      s.expect(byRole("button", { name: "Collapse all" })).toBeAbsent();
    }),
  ),
);

it.effect("an address with no PRD in it is not found, and shows nothing of the PRD before it", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* openedReader(ROADMAP_PATH, viewOf(ROADMAP, MARKDOWN));
      s.pipe(prdScrolledTo("prd.roadmap"));
      s.subscription(
        "address",
        Message.ChangedUrl({
          url: { hash: "", pathname: `/w/${PERSONAL.id}/d/nonsense`, search: "" },
        }),
      );
      s.pipe(remembered(PERSONAL.id));
      s.expect(byRole("alert")).toHaveText("That is not the address of a PRD.");
      s.expect(byRole("region", { name: "PRD" })).toBeAbsent();
    }),
  ),
);

it.effect(
  "an old address with a section after it keeps the section when the slug is replaced",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* openedReader(
          `/w/${PERSONAL.id}/d/doc_cccccccccccc-old-name/prd/prd.goal`,
          viewOf(ROADMAP, MARKDOWN),
        );
        s.resolve(ReplaceUrl.make({ path: `${ROADMAP_PATH}/prd/prd.goal` }), completed);
        s.pipe(prdScrolledTo("prd.roadmap"));
      }),
    ),
);

it.effect("the copied mark belongs to the PRD whose command was copied", () =>
  inHostedBuild(
    Effect.sync(() => {
      const shown = update(
        update(
          init(Option.getOrThrow(urlFromString(`https://prddd.test${ROADMAP_PATH}`))).model,
          signedIn(meOf([PERSONAL])),
        ).model,
        settledDocument(ROADMAP.id, Result.succeed(viewOf(ROADMAP, MARKDOWN))),
      );
      const copied = update(
        shown.model,
        documentsMessage(DocumentsMessage.CompletedCopyConnect({ isCopied: true })),
      );
      const other = update(
        copied.model,
        Message.ChangedUrl({
          url: { hash: "", pathname: `/w/${PERSONAL.id}/d/doc_dddddddddddd-notes`, search: "" },
        }),
      );
      const hosted = Option.getOrThrow(other.model.maybeHosted);
      expect(hosted.documents.isConnectCopied).toBe(false);
    }),
  ),
);

it.effect(
  "an old address of a renamed PRD opens it, and is replaced by the one its title makes",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* openedReader(
          `/w/${PERSONAL.id}/d/doc_cccccccccccc-old-name`,
          viewOf(ROADMAP, MARKDOWN),
        );
        s.resolve(ReplaceUrl.make({ path: ROADMAP_PATH }), completed);
        s.pipe(prdScrolledTo("prd.roadmap"));
        s.expect(byRole("region", { name: "PRD" })).toExist();
      }),
    ),
);

it.effect("a PRD of another workspace, and one that did not load, are not shown", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const elsewhere = documentOf("doc_cccccccccccc", "Roadmap", "w_bbbbbbbbbbbb");
      const s = yield* openedReader(ROADMAP_PATH, viewOf(elsewhere, MARKDOWN), false);
      s.expect(byRole("alert")).toHaveText("That PRD is not in this workspace.");
      s.expect(byRole("region", { name: "PRD" })).toBeAbsent();

      const t = yield* HtmlScene.make(Viewer, {
        maybeUrl: urlFromString(`https://prddd.test${ROADMAP_PATH}`),
      });
      t.resolve(LoadMe, signedIn(meOf([PERSONAL])));
      t.pipe(remembered(PERSONAL.id));
      t.resolve(
        LoadDocument.make({ document: ROADMAP.id }),
        settledDocument(ROADMAP.id, Result.fail({ message: "There is no such PRD.", status: 404 })),
      );
      t.expect(byRole("alert")).toHaveText("There is no such PRD.");
    }),
  ),
);

// THE TITLE FILTER

it.effect.prop(
  "typing in the filter asks for the workspace's PRDs with that text, and shows what came back",
  [Schema.NonEmptyString],
  ([query]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* inWorkspace(loadedOf([ROADMAP, documentOf("doc_dddddddddddd", "Notes")]));
        s.type(byRole("searchbox", { name: "Filter PRDs" }), query);
        const asked = LoadWorkspace.make({ filter: query, workspace: PERSONAL.id });
        s.expectExact(asked);
        s.resolve(
          asked,
          workspaceLoaded(
            PERSONAL.id,
            Result.succeed(loadedOf([documentOf("doc_dddddddddddd", "Notes")])),
            query,
          ),
        );
        s.expect(data("document")).toHaveCount(1);
        s.expect(byRole("searchbox", { name: "Filter PRDs" })).toHaveValue(query);
      }),
    ),
);

it.effect("a filter that matches nothing says so, and the box stays to change it", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* inWorkspace(loadedOf([ROADMAP]));
      s.type(byRole("searchbox", { name: "Filter PRDs" }), "zzz");
      s.resolve(
        LoadWorkspace.make({ filter: "zzz", workspace: PERSONAL.id }),
        workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([])), "zzz"),
      );
      s.expect(data("no-match")).toHaveText('No PRD\'s title has "zzz" in it.');
      s.expect(data("empty", "workspace")).toBeAbsent();
      s.expect(byRole("searchbox", { name: "Filter PRDs" })).toExist();
    }),
  ),
);

// WHAT THE UPDATE IGNORES

const listedModel = (loaded: ReturnType<typeof loadedOf>) => {
  const start = init(Option.getOrThrow(urlFromString(`https://prddd.test/w/${PERSONAL.id}`))).model;
  const signed = update(start, signedIn(meOf([PERSONAL]))).model;
  return update(signed, workspaceLoaded(PERSONAL.id, Result.succeed(loaded))).model;
};

const IGNORED: ReadonlyArray<readonly [string, Message]> = [
  [
    "the PRDs of another workspace",
    workspaceLoaded("w_zzzzzzzzzzzz", Result.succeed(loadedOf([]))),
  ],
  [
    "an answer for a filter that is not the box's now",
    workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([])), "stale"),
  ],
  [
    "a made PRD nobody asked for",
    documentsMessage(
      DocumentsMessage.SettledCreate({ result: Result.succeed(ROADMAP), workspace: PERSONAL.id }),
    ),
  ],
  [
    "an import nobody asked for",
    documentsMessage(
      DocumentsMessage.SettledImport({ result: Result.succeed(ROADMAP), workspace: PERSONAL.id }),
    ),
  ],
  [
    "a rename nobody asked for",
    documentsMessage(
      DocumentsMessage.SettledRename({
        id: ROADMAP.id,
        result: Result.succeed(documentOf(ROADMAP.id, "Other")),
      }),
    ),
  ],
  [
    "a picker that was dismissed",
    documentsMessage(DocumentsMessage.ChoseImportFiles({ files: [] })),
  ],
  [
    "a PRD the reader did not ask for",
    settledDocument(ROADMAP.id, Result.succeed(viewOf(ROADMAP, MARKDOWN))),
  ],
  ["a dismissed note that is not there", documentsMessage(DocumentsMessage.ClickedDismissNotice())],
  [
    "a title typed with no rename open",
    documentsMessage(DocumentsMessage.ChangedRename({ title: "x" })),
  ],
  ["a rename saved with none open", documentsMessage(DocumentsMessage.SubmittedRename())],
  [
    "a rename of a PRD that is not listed",
    documentsMessage(DocumentsMessage.ClickedRename({ id: "doc_zzzzzzzzzzzz" })),
  ],
];

it.effect.each(IGNORED)("the update ignores %s", ([, message]) =>
  inHostedBuild(
    Effect.sync(() => {
      const model = listedModel(loadedOf([ROADMAP]));
      const next = update(model, message);
      expect(next.model).toEqual(model);
      expect(commandsOf(next)).toEqual([]);
    }),
  ),
);

it.effect(
  "the list's actions do nothing off the list: not on the shared screen, and not signed out",
  () =>
    inHostedBuild(
      Effect.sync(() => {
        const model = listedModel(loadedOf([ROADMAP]));
        const shared = update(
          model,
          Message.ChangedUrl({ url: { hash: "", pathname: "/shared", search: "" } }),
        );
        const out = update(
          init(Option.getOrThrow(urlFromString(`https://prddd.test/w/${PERSONAL.id}`))).model,
          documentsMessage(DocumentsMessage.ClickedNewPrd()),
        );
        Array.forEach(
          [
            DocumentsMessage.ClickedNewPrd(),
            DocumentsMessage.ClickedImport(),
            DocumentsMessage.ChangedFilter({ query: "x" }),
            DocumentsMessage.ClickedRename({ id: ROADMAP.id }),
          ],
          (message) => {
            const next = update(shared.model, documentsMessage(message));
            expect(next.model).toEqual(shared.model);
            expect(commandsOf(next)).toEqual([]);
          },
        );
        expect(commandsOf(out)).toEqual([]);
      }),
    ),
);

it.effect("while a PRD is being made, another New PRD, an import and a rename start nothing", () =>
  inHostedBuild(
    Effect.sync(() => {
      const making = update(
        listedModel(loadedOf([ROADMAP])),
        documentsMessage(DocumentsMessage.ClickedNewPrd()),
      );
      expect(Array.map(commandsOf(making), globalThis.String)).toEqual([
        globalThis.String(CreateDocument.make({ workspace: PERSONAL.id })),
      ]);
      Array.forEach(
        [
          DocumentsMessage.ClickedNewPrd(),
          DocumentsMessage.ClickedImport(),
          DocumentsMessage.ClickedRename({ id: ROADMAP.id }),
          DocumentsMessage.ChoseImportFiles({ files: [markdownFile("a.md", "# A\n")] }),
        ],
        (message) => {
          const next = update(making.model, documentsMessage(message));
          expect(next.model).toEqual(making.model);
          expect(commandsOf(next)).toEqual([]);
        },
      );
    }),
  ),
);

it.effect(
  "a PRD made in another workspace does not land in the list of the one that is waiting",
  () =>
    inHostedBuild(
      Effect.sync(() => {
        const making = update(
          listedModel(loadedOf([ROADMAP])),
          documentsMessage(DocumentsMessage.ClickedNewPrd()),
        );
        const late = update(
          making.model,
          documentsMessage(
            DocumentsMessage.SettledCreate({
              result: Result.succeed(documentOf("doc_dddddddddddd", "Elsewhere", "w_bbbbbbbbbbbb")),
              workspace: "w_bbbbbbbbbbbb",
            }),
          ),
        );
        expect(late.model).toEqual(making.model);
        expect(commandsOf(late)).toEqual([]);
      }),
    ),
);
