import { Document, RoomMessage } from "@prddd/contract/hosted";
import { it } from "@effect/vitest";
import { Subscription } from "@effect/ui";
import { HtmlScene } from "@effect/ui/html/testing";
import { Effect, Option, Result, Schema, Struct } from "effect";

import { Viewer } from "../../src/app.ts";
import { DocumentsMessage } from "../../src/hosted/directory.ts";
import { LoadDocLinks } from "../../src/hosted/docLinksUpdate.ts";
import { LoadThreads } from "../../src/hosted/discussionUpdate.ts";
import { LoadDocument, LoadWorkspace, documentsMessage } from "../../src/hosted/documents.ts";
import { LoadRoomState, liveMessage } from "../../src/hosted/live.ts";
import { LiveMessage, RoomState } from "../../src/hosted/liveModel.ts";
import { prdTraceOf } from "../../src/hosted/prdTrace.ts";
import { KNOWN_WAYS } from "../../src/hosted/model.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { hostedMessage } from "../../src/message.ts";
import { SCREEN_ATTRIBUTE } from "../../src/public-article.ts";
import { urlFromString } from "../../src/url.ts";
import { attr, byRole, data, prdScrolledTo } from "../fixtures.ts";
import {
  ACME,
  PERSONAL,
  docLinksLoaded,
  threadsLoaded,
  documentOf,
  inHostedBuild,
  loadedOf,
  meOf,
  signedIn,
  signedOut,
  viewOf,
  workspaceLoaded,
} from "./support.ts";

// A visitor with no account (`spec.hosted-launch.route-guard`): a public PRD's address opens the
// reader, a private one's says it is not available, and any other address asks for a sign-in at
// the same address.

const MARKDOWN = "# Roadmap\n\n## Goal\n\nShip the first version.\n";
const PRIVATE = documentOf("doc_cccccccccccc", "Roadmap");
const PUBLIC = Schema.decodeUnknownSync(Document)(
  Struct.assign(Schema.encodeSync(Document)(PRIVATE), { visibility: "public" }),
);
const READER_PATH = `/w/${PERSONAL.id}/d/doc_cccccccccccc-roadmap`;
const FIRST_SECTION = Option.getOrThrow(
  Option.fromIterable(prdTraceOf("Roadmap", MARKDOWN).prd.sections),
).id;

const openedAt = (path: string) =>
  HtmlScene.make(Viewer, { maybeUrl: urlFromString(`https://prddd.test${path}`) });

const settledDocument = (
  result: Parameters<typeof DocumentsMessage.SettledLoadDocument>[0]["result"],
) => documentsMessage(DocumentsMessage.SettledLoadDocument({ document: PRIVATE.id, result }));

/** The visitor opens the PRD's address and the server answers with `view`, or refuses. */
const visiting = (result: Parameters<typeof settledDocument>[0]) =>
  Effect.gen(function* () {
    const s = yield* openedAt(READER_PATH);
    s.resolve(LoadMe, signedOut(KNOWN_WAYS));
    s.resolve(LoadDocument.make({ document: PRIVATE.id }), settledDocument(result));
    return s;
  });

/** The visitor reads the public PRD: the answer, its links, and the reader's scroll. */
const reading = Effect.gen(function* () {
  const s = yield* visiting(Result.succeed(viewOf(PUBLIC, MARKDOWN, "read")));
  s.resolve(LoadDocLinks.make({ document: PRIVATE.id }), docLinksLoaded(PRIVATE.id));
  s.resolve(LoadThreads.make({ document: PRIVATE.id }), threadsLoaded(PRIVATE.id));
  s.pipe(prdScrolledTo(FIRST_SECTION));
  return s;
});

it.effect(
  "signed out, a public PRD's address opens the reader with its text and Export, and no sign-in screen",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* openedAt(READER_PATH);
        s.resolve(LoadMe, signedOut(KNOWN_WAYS));
        // The server's article stays until the PRD that replaces it has arrived.
        s.expect(data("loading")).toHaveText("Loading the PRD...");
        s.expect(attr(SCREEN_ATTRIBUTE)).toBeAbsent();
        s.resolve(
          LoadDocument.make({ document: PRIVATE.id }),
          settledDocument(Result.succeed(viewOf(PUBLIC, MARKDOWN, "read"))),
        );
        s.resolve(LoadDocLinks.make({ document: PRIVATE.id }), docLinksLoaded(PRIVATE.id));
        s.resolve(LoadThreads.make({ document: PRIVATE.id }), threadsLoaded(PRIVATE.id));
        s.pipe(prdScrolledTo(FIRST_SECTION));
        s.expect(data("screen", "reader")).toExist();
        s.expect(byRole("region", { name: "PRD" })).toHaveText(/first version/u);
        s.expect(byRole("link", { name: "Export" })).toHaveAttribute("download");
        s.expect(byRole("link", { name: "Edit" })).toBeAbsent();
        s.expect(byRole("link", { name: "History" })).toBeAbsent();
        s.expect(byRole("button", { name: "Share" })).toBeAbsent();
        s.expect(byRole("heading", { name: "Connect implementation" })).toBeAbsent();
        // The PRD pane is the reader's only column: no empty card column is left beside it.
        s.expect(data("unplanned")).toHaveAttribute("data-columns", "1");
        s.expect(data("reader-card")).toBeAbsent();
        s.expect(data("sign-in")).toBeAbsent();
        // The top bar offers the sign-in, and there is no workspace to switch.
        s.expect(byRole("button", { name: "Sign in" })).toExist();
        s.expect(data("switcher")).toBeAbsent();
      }),
    ),
);

it.effect(
  "signed out, a private PRD's address is refused: Not available and Sign in, and no title",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* visiting(Result.fail({ message: "Not found.", status: 404 }));
        s.expect(byRole("heading", { name: "Not available" })).toExist();
        s.expect(data("not-available-sign-in")).toHaveText("Sign in");
        s.expect(byRole("heading", { name: "Roadmap" })).toBeAbsent();
        s.expect(byRole("region", { name: "PRD" })).toBeAbsent();
        // The refusal replaces the server's article, so no text of the document stays beside it.
        s.expect(attr(SCREEN_ATTRIBUTE)).toExist();
        s.click(data("not-available-sign-in"));
        s.expect(data("sign-in")).toExist();
      }),
    ),
);

it.effect.each([
  ["a server error", { message: "Internal server error.", status: 500 }],
  ["no response", { message: "Failed to fetch.", status: 0 }],
] as const)(
  "signed out, a PRD that failed to load with %s says why, not Not available",
  ([, refused]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* visiting(Result.fail(refused));
        s.expect(byRole("alert")).toHaveText(refused.message);
        s.expect(byRole("heading", { name: "Not available" })).toBeAbsent();
        s.expect(data("not-available-sign-in")).toBeAbsent();
      }),
    ),
);

it.effect(
  "the top bar's Sign in draws the sign-in screen at the same address, and Back returns to the PRD",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading;
        s.click(data("sign-in-link"));
        s.expect(data("sign-in")).toExist();
        s.expect(data("screen", "reader")).toBeAbsent();
        s.expect(data("sign-in-link")).toBeAbsent();
        s.expect(byRole("button", { name: "Back" })).toExist();
        s.click(byRole("button", { name: "Back" }));
        s.pipe(prdScrolledTo(FIRST_SECTION));
        s.expect(data("sign-in")).toBeAbsent();
        s.expect(byRole("region", { name: "PRD" })).toHaveText(/first version/u);
      }),
    ),
);

it.effect(
  "signed out at a workspace's address, the sign-in screen shows there and asks for nothing",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* openedAt(`/w/${PERSONAL.id}`);
        s.resolve(LoadMe, signedOut(KNOWN_WAYS));
        s.expect(data("sign-in")).toExist();
        s.expect(data("screen")).toBeAbsent();
        // There is nothing to go back to, and no sign-in link beside the sign-in screen.
        s.expect(data("sign-in-link")).toBeAbsent();
        s.expectNone();
        // The same address, once the person is signed in, opens the workspace's list.
        const back = yield* openedAt(`/w/${PERSONAL.id}`);
        back.resolve(LoadMe, signedIn(meOf([PERSONAL])));
        back.resolve(
          RememberWorkspace.make({ id: PERSONAL.id }),
          hostedMessage(HostedMessage.CompletedRememberWorkspace()),
        );
        back.resolve(
          LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
          workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([]))),
        );
        back.expect(data("screen", "workspace")).toExist();
        back.expect(data("sign-in")).toBeAbsent();
      }),
    ),
);

it.effect(
  "signed in as a guest, the workspace that invited them is not one of theirs, and the PRD they were invited to opens",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const invited = documentOf(PRIVATE.id, "Roadmap", ACME.id);
        const guest = meOf(
          [PERSONAL],
          [{ access: "read", id: invited.id, title: "Roadmap", workspaceName: "Acme" }],
        );
        const s = yield* openedAt(`/w/${ACME.id}`);
        s.resolve(LoadMe, signedIn(guest));
        s.expect(data("screen", "workspace-missing")).toHaveText(
          /That workspace is not one of yours\./u,
        );
        s.expectNone();
        const t = yield* openedAt(`/w/${ACME.id}/d/doc_cccccccccccc-roadmap`);
        t.resolve(LoadMe, signedIn(guest));
        t.resolve(
          LoadDocument.make({ document: invited.id }),
          settledDocument(Result.succeed(viewOf(invited, MARKDOWN, "read"))),
        );
        t.resolve(LoadDocLinks.make({ document: invited.id }), docLinksLoaded(invited.id));
        t.resolve(LoadThreads.make({ document: invited.id }), threadsLoaded(invited.id));
        t.pipe(prdScrolledTo(FIRST_SECTION));
        t.expect(byRole("region", { name: "PRD" })).toHaveText(/first version/u);
        // A person signed in has the screens a member's access allows.
        t.expect(byRole("link", { name: "History" })).toExist();
        t.expect(byRole("button", { name: "Sign in" })).toBeAbsent();
      }),
    ),
);

it.effect("the room telling a visitor their access is gone shows Not available", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading;
      const socket = Subscription.keyOf("live", [PRIVATE.id, 0]);
      s.subscription(
        socket,
        liveMessage(LiveMessage.OpenedSocket({ connection: 0, document: PRIVATE.id })),
      );
      s.resolve(
        LoadRoomState.make({ document: PRIVATE.id }),
        liveMessage(
          LiveMessage.SettledLoadState({
            document: PRIVATE.id,
            result: Result.succeed(Schema.decodeUnknownSync(RoomState)({ revisions: [], seq: 1 })),
          }),
        ),
      );
      // The room tells the visitor their access is gone before it closes the socket.
      s.subscription(
        socket,
        liveMessage(
          LiveMessage.ReceivedRoomMessage({
            connection: 0,
            document: PRIVATE.id,
            message: Schema.decodeUnknownSync(RoomMessage)({ access: "none", type: "access" }),
          }),
        ),
      );
      s.expect(byRole("heading", { name: "Not available" })).toExist();
      s.expect(byRole("region", { name: "PRD" })).toBeAbsent();
      s.expect(attr(SCREEN_ATTRIBUTE)).toExist();
    }),
  ),
);

it.effect("the sign-in screen drawn over a public PRD keeps the server's article hidden", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading;
      s.click(data("sign-in-link"));
      s.expect(data("sign-in")).toExist();
      s.expect(attr(SCREEN_ATTRIBUTE)).toExist();
    }),
  ),
);

it.effect("a sign-in that sent the visitor back unsigned shows why, at the PRD's address", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* openedAt(`${READER_PATH}?error=INVALID_TOKEN`);
      s.resolve(LoadMe, signedOut(KNOWN_WAYS));
      s.expect(byRole("alert")).toHaveText(/That link did not work/u);
      s.expect(data("way", "email")).toExist();
      s.resolve(
        LoadDocument.make({ document: PRIVATE.id }),
        settledDocument(Result.fail({ message: "Nope.", status: 404 })),
      );
    }),
  ),
);

it.effect("a socket the room closed with 4410 clears the PRD from the visitor's page", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading;
      const socket = Subscription.keyOf("live", [PRIVATE.id, 0]);
      s.subscription(
        socket,
        liveMessage(LiveMessage.OpenedSocket({ connection: 0, document: PRIVATE.id })),
      );
      s.resolve(
        LoadRoomState.make({ document: PRIVATE.id }),
        liveMessage(
          LiveMessage.SettledLoadState({
            document: PRIVATE.id,
            result: Result.succeed(Schema.decodeUnknownSync(RoomState)({ revisions: [], seq: 1 })),
          }),
        ),
      );
      s.expect(byRole("region", { name: "PRD" })).toExist();
      s.subscription(
        socket,
        liveMessage(LiveMessage.ClosedSocket({ code: 4410, connection: 0, document: PRIVATE.id })),
      );
      s.expect(byRole("heading", { name: "Not available" })).toExist();
      s.expect(byRole("region", { name: "PRD" })).toBeAbsent();
      s.expect(byRole("heading", { name: "Roadmap" })).toBeAbsent();
    }),
  ),
);
