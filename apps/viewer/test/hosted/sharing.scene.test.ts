import { Access, Document, Invitation } from "@prddd/contract/hosted";
import { expect as assert, it } from "@effect/vitest";
import { HtmlScene } from "@effect/ui/html/testing";
import { Array, Effect, Option, Predicate, Result, Schema, String, Struct } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { expect, vi } from "vitest";

import { Viewer } from "../../src/app.ts";
import {
  fetchAccess,
  inviteGuest,
  makePrivate,
  makePublic,
  removeGrant,
  setGrant,
  setMemberAccess,
} from "../../src/hosted/api.ts";
import { DocumentsMessage, Opened } from "../../src/hosted/directory.ts";
import { LoadDocLinks } from "../../src/hosted/docLinksUpdate.ts";
import { LoadThreads } from "../../src/hosted/discussionUpdate.ts";
import { LoadDocument, LoadWorkspace, documentsMessage } from "../../src/hosted/documents.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { Dialog, SharingMessage, Step, type Roster } from "../../src/hosted/sharing.ts";
import {
  FocusSharing,
  InviteGuest,
  LoadAccess,
  MakePrivate,
  MakePublic,
  RemoveGrant,
  SetGrant,
  SetMemberAccess,
  sharingMessage,
} from "../../src/hosted/sharingUpdate.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import {
  PRIVATE_EFFECTS,
  PRIVATE_LINE,
  PUBLIC_EXPOSES,
  PUBLIC_LINE,
  PUBLIC_STAYS_PRIVATE,
  memberLineOf,
} from "../../src/hosted/view/sharingView.ts";
import { init } from "../../src/init.ts";
import { Message, hostedMessage } from "../../src/message.ts";
import { PushUrl } from "../../src/route.ts";
import type { Model } from "../../src/model.ts";
import { update } from "../../src/update.ts";
import { UrlRequest, urlFromString } from "../../src/url.ts";
import { byRole, data, inside, prdScrolledTo, sent, tag, type ViewerSteps } from "../fixtures.ts";
import { ACME_ADMIN, ACME_MEMBER, refusal } from "./settingsSupport.ts";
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
  viewOf,
  workspaceLoaded,
} from "./support.ts";

const MARKDOWN = "# Roadmap\n\n## Goal\n\nShip the first version.\n";
const PRIVATE_DOC = documentOf("doc_cccccccccccc", "Roadmap", ACME.id);
const PATH = `/w/${ACME.id}/d/doc_cccccccccccc-roadmap`;
const PUBLIC_DOC = Schema.decodeUnknownSync(Document)(
  Struct.assign(Schema.encodeSync(Document)(PRIVATE_DOC), { visibility: "public" }),
);

const NO_MEMBER_ACCESS_DOC = Schema.decodeUnknownSync(Document)(
  Struct.assign(Schema.encodeSync(Document)(PRIVATE_DOC), { memberAccess: "none" }),
);

const escaped = (text: string): string => String.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")(text);

const subjectOf = (document: Document) => ({
  access: "manage" as const,
  id: document.id,
  memberAccess: document.memberAccess,
  title: document.title,
  visibility: document.visibility,
  workspaceName: Option.some("Acme"),
});

// WHO IS SHOWN

const personOf = (
  userId: string,
  name: string,
  kind: "guest" | "member",
  access: Access,
  reason: "admin" | "invited" | "member-access" | "owner",
): Roster["people"][number] => ({
  access,
  email: `${String.toLowerCase(name)}@example.com`,
  kind,
  name,
  reason,
  userId,
});

const ADA = personOf("u_ada", "Ada", "member", "manage", "admin");
const OWEN = personOf("u_owen", "Owen", "member", "manage", "owner");
const MIA = personOf("u_mia", "Mia", "member", "manage", "invited");
const NORA = personOf("u_nora", "Nora", "member", "edit", "member-access");
const GUS = personOf("u_gus", "Gus", "guest", "comment", "invited");

/** A guest invitation to this PRD that has not been answered. */
const invitationOf = (id: string, email: string, access: "comment" | "read") =>
  Schema.decodeUnknownSync(Invitation)({
    access,
    documentId: PRIVATE_DOC.id,
    email,
    expiresAt: "2026-12-06T10:00:00.000Z",
    id,
    invitedBy: "u_ada",
    kind: "document",
    status: "pending",
    workspaceId: ACME.id,
  });

const rosterOf = (people: Roster["people"], invitations: Roster["invitations"] = []): Roster => ({
  invitations,
  memberAccess: PRIVATE_DOC.memberAccess,
  people,
  visibility: "private",
});

/** The roster as the server has it for `document`: what the members have and its visibility are the document's. */
const rosterFor = (document: Document, roster: Roster): Roster =>
  Struct.assign(roster, { memberAccess: document.memberAccess, visibility: document.visibility });

const ROSTER = rosterOf(
  [ADA, OWEN, MIA, NORA, GUS],
  [invitationOf("inv_aaaaaaaaaaaa", "hopper@example.com", "read")],
);

// THE SCREEN

const completed = Message.CompletedNavigation();

/** The browser stored the workspace a person opened. */
const remembered = (id: string) => (s: ViewerSteps) =>
  s.resolve(
    RememberWorkspace.make({ id }),
    hostedMessage(HostedMessage.CompletedRememberWorkspace()),
  );

const settledDocument = (
  document: string,
  result: Parameters<typeof DocumentsMessage.SettledLoadDocument>[0]["result"],
) => documentsMessage(DocumentsMessage.SettledLoadDocument({ document, result }));

/** The answer to the request numbered `request`: the first one a dialog sends is number 1. */
const accessLoaded = (
  document: string,
  result: Result.Result<Roster, ReturnType<typeof refusal>>,
  request = 1,
) => sharingMessage(SharingMessage.SettledLoadAccess({ document, request, result }));

/** Focus moved to the dialog or back to "Share". */
const focused = (target: "dialog" | "share") => (s: ViewerSteps) =>
  s.resolve(FocusSharing.make({ target }), sharingMessage(SharingMessage.CompletedFocus()));

/** Ada, in Acme with this role, reads the Roadmap PRD with this access to it. */
const atReader = (document: Document, access: string, workspace = ACME_ADMIN) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, {
      maybeUrl: urlFromString(`https://prddd.test${PATH}`),
    });
    s.resolve(LoadMe, signedIn(meOf([PERSONAL, workspace])));
    s.pipe(remembered(ACME.id));
    s.resolve(
      LoadDocument.make({ document: document.id }),
      settledDocument(document.id, Result.succeed(viewOf(document, MARKDOWN, access))),
    );
    s.resolve(LoadDocLinks.make({ document: document.id }), docLinksLoaded(document.id));
    s.resolve(LoadThreads.make({ document: document.id }), threadsLoaded(document.id));
    s.pipe(prdScrolledTo("prd.roadmap"));
    return s;
  });

/** The same, and the dialog is open with `roster`. */
const atDialog = (document: Document, roster: Roster = ROSTER) =>
  Effect.gen(function* () {
    const s = yield* atReader(document, "manage");
    s.click(byRole("button", { name: "Share" }));
    s.expectExact(
      LoadAccess.make({ document: document.id, request: 1 }),
      FocusSharing.make({ target: "dialog" }),
    );
    s.resolve(
      LoadAccess.make({ document: document.id, request: 1 }),
      accessLoaded(document.id, Result.succeed(rosterFor(document, roster))),
    );
    s.pipe(focused("dialog"));
    return s;
  });

const dialog = byRole("dialog", { name: "Share Roadmap" });

/** A click on an anchor of the page, as the address subscription sends it. */
const followed = (path: string) =>
  sent(
    Message.ClickedLink({
      request: UrlRequest.Internal({ url: { hash: "", pathname: path, search: "" } }),
    }),
  );

// EXPLAINING

it.effect(
  "Share opens a dialog that says who has access and why: the members' line, each person with their level and reason, the invitations still waiting and the visibility",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atReader(PRIVATE_DOC, "manage");
        s.expect(dialog).toBeAbsent();
        s.click(byRole("button", { name: "Share" }));
        s.expectExact(
          LoadAccess.make({ request: 1, document: PRIVATE_DOC.id }),
          FocusSharing.make({ target: "dialog" }),
        );
        s.pipe(focused("dialog"));
        s.expect(byRole("status")).toHaveText("Loading who has access...");
        s.resolve(
          LoadAccess.make({ request: 1, document: PRIVATE_DOC.id }),
          accessLoaded(PRIVATE_DOC.id, Result.succeed(ROSTER)),
        );

        s.expect(dialog).toExist();
        s.expect(data("member-line")).toHaveText("Everyone in Acme can edit.");
        s.expect(data("person", "u_owen")).toHaveText(/Owen.*member.*Owner.*Can manage/u);
        s.expect(data("person", "u_ada")).toHaveText(/Ada.*member.*Admin.*Can manage/u);
        s.expect(data("person", "u_gus")).toHaveText(/Gus.*guest.*Invited/u);
        s.expect(data("person", "u_nora")).toHaveText(/Nora.*member.*Member access/u);
        s.expect(data("invitation", "inv_aaaaaaaaaaaa")).toHaveText(
          /hopper@example.com, Can read\. Waiting for an answer\./u,
        );
        s.expect(data("visibility", "private")).toHaveText(PRIVATE_LINE);

        // Owners and admins have `manage` from their role, so their level is not a menu, and
        // there is no grant to remove. A member's or guest's is, and a guest's stops at a comment.
        s.expect(byRole("combobox", { name: "Access of Owen" })).toBeAbsent();
        s.expect(byRole("combobox", { name: "Access of Ada" })).toBeAbsent();
        s.expect(byRole("button", { name: "Remove Ada" })).toBeAbsent();
        s.expect(byRole("button", { name: "Remove Gus" })).toExist();
        s.expect(byRole("button", { name: "Remove Nora" })).toBeAbsent();
        // Everyone in Acme can edit, so a member's menu starts there: a lower grant would change nothing.
        s.expect(
          inside(byRole("combobox", { name: "Access of Mia" }), byRole("option")),
        ).toHaveCount(2);
        s.expect(
          inside(
            byRole("combobox", { name: "Access of Mia" }),
            byRole("option", { name: "Can read" }),
          ),
        ).toBeAbsent();
        s.expect(
          inside(byRole("combobox", { name: "Access of Gus" }), byRole("option")),
        ).toHaveCount(2);
        expect(
          memberLineOf(Struct.assign(subjectOf(PRIVATE_DOC), { memberAccess: "none" as const })),
        ).toBe("Being in Acme gives no access to this PRD by itself.");
      }),
    ),
);

it.effect("the dialog closes with Close and with Escape, and Share opens it again", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atDialog(PRIVATE_DOC);
      s.click(byRole("button", { name: "Close" }));
      s.expect(dialog).toBeAbsent();
      // Focus goes back to the button that opened it.
      s.expectExact(FocusSharing.make({ target: "share" }));
      s.pipe(focused("share"));
      s.click(byRole("button", { name: "Share" }));
      s.expectExact(
        LoadAccess.make({ request: 2, document: PRIVATE_DOC.id }),
        FocusSharing.make({ target: "dialog" }),
      );
      s.pipe(focused("dialog"));
      s.resolve(
        LoadAccess.make({ request: 2, document: PRIVATE_DOC.id }),
        accessLoaded(PRIVATE_DOC.id, Result.succeed(ROSTER), 2),
      );
      s.expect(dialog).toExist();
      s.fireDocument("keydown", { key: "Escape" });
      s.expect(dialog).toBeAbsent();
      s.expectExact(FocusSharing.make({ target: "share" }));
      s.pipe(focused("share"));
    }),
  ),
);

it.effect("a list that does not load says why, and the dialog can be closed", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atReader(PRIVATE_DOC, "manage");
      s.click(byRole("button", { name: "Share" }));
      s.pipe(focused("dialog"));
      s.resolve(
        LoadAccess.make({ request: 1, document: PRIVATE_DOC.id }),
        accessLoaded(PRIVATE_DOC.id, Result.fail(refusal("Something went wrong.", 500))),
      );
      s.expect(byRole("alert")).toHaveText("Something went wrong.");
      s.click(byRole("button", { name: "Close" }));
      s.expect(dialog).toBeAbsent();
      s.pipe(focused("share"));
    }),
  ),
);

it.effect(
  "a member without manage sees the explanation and no controls, and nothing is asked for",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atReader(PRIVATE_DOC, "edit", ACME_MEMBER);
        s.click(byRole("button", { name: "Share" }));
        s.expectExact(FocusSharing.make({ target: "dialog" }));
        s.pipe(focused("dialog"));
        s.expect(dialog).toExist();
        s.expect(data("member-line")).toHaveText("Everyone in Acme can edit.");
        s.expect(data("your-access")).toHaveText("You can edit this PRD.");
        s.expect(data("visibility", "private")).toHaveText(PRIVATE_LINE);
        s.expect(inside(dialog, tag("select"))).toBeAbsent();
        s.expect(inside(dialog, tag("input"))).toBeAbsent();
        s.expect(inside(dialog, tag("form"))).toBeAbsent();
        s.expect(byRole("button", { name: "Make public…" })).toBeAbsent();
        s.expect(byRole("button", { name: "Invite a guest" })).toBeAbsent();
        // Close is the dialog's one button.
        s.expect(inside(dialog, tag("button"))).toHaveCount(1);
      }),
    ),
);

// MAKING IT PUBLIC OR PRIVATE

it.effect(
  "Make public… lists what becomes public and what stays private, sends nothing, and only Make public sends the request; the dialog then says Public",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atDialog(PRIVATE_DOC);
        s.click(byRole("button", { name: "Make public…" }));
        s.expectNone();
        const step = data("confirm", "public");
        Array.forEach(PUBLIC_EXPOSES, (line) =>
          s.expect(step).toHaveText(new RegExp(escaped(line), "u")),
        );
        s.expect(data("stays-private")).toHaveText(PUBLIC_STAYS_PRIVATE);
        // Still private until the second step is taken.
        s.expect(data("visibility", "private")).toHaveText(PRIVATE_LINE);
        s.expect(byRole("button", { name: "Make public…" })).toBeAbsent();

        // Cancelling sends nothing either, and the first step is there again.
        s.click(byRole("button", { name: "Cancel" }));
        s.expectNone();
        s.expect(step).toBeAbsent();
        s.click(byRole("button", { name: "Make public…" }));
        s.click(byRole("button", { name: "Make public" }));
        s.expectExact(MakePublic.make({ request: 2, document: PRIVATE_DOC.id }));
        s.expect(data("working")).toHaveText("Making the PRD public...");
        s.resolve(
          MakePublic.make({ request: 2, document: PRIVATE_DOC.id }),
          sharingMessage(
            SharingMessage.SettledSetVisibility({
              request: 2,
              document: PRIVATE_DOC.id,
              result: Result.void,
              visibility: "public",
            }),
          ),
        );
        s.expect(data("visibility", "public")).toHaveText(PUBLIC_LINE);
        s.expect(byRole("button", { name: "Make private…" })).toExist();
        s.expect(data("working")).toBeAbsent();
      }),
    ),
);

it.effect(
  "Make private… says what a signed-out visitor, search and copies lose or keep, and after confirming the dialog shows Private",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atDialog(PUBLIC_DOC);
        s.expect(data("visibility", "public")).toHaveText(PUBLIC_LINE);
        s.click(byRole("button", { name: "Make private…" }));
        s.expectNone();
        Array.forEach(PRIVATE_EFFECTS, (line) =>
          s.expect(data("confirm", "private")).toHaveText(new RegExp(escaped(line), "u")),
        );
        s.expect(data("visibility", "public")).toHaveText(PUBLIC_LINE);
        s.click(byRole("button", { name: "Make private" }));
        s.expectExact(MakePrivate.make({ request: 2, document: PUBLIC_DOC.id }));
        s.resolve(
          MakePrivate.make({ request: 2, document: PUBLIC_DOC.id }),
          sharingMessage(
            SharingMessage.SettledSetVisibility({
              request: 2,
              document: PUBLIC_DOC.id,
              result: Result.void,
              visibility: "private",
            }),
          ),
        );
        s.expect(data("visibility", "private")).toHaveText(PRIVATE_LINE);
        s.expect(byRole("button", { name: "Make public…" })).toExist();
      }),
    ),
);

it.effect("a refusal to make a PRD public is shown in the API's words and leaves it private", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atDialog(PRIVATE_DOC);
      s.click(byRole("button", { name: "Make public…" }));
      s.click(byRole("button", { name: "Make public" }));
      s.resolve(
        MakePublic.make({ request: 2, document: PRIVATE_DOC.id }),
        sharingMessage(
          SharingMessage.SettledSetVisibility({
            request: 2,
            document: PRIVATE_DOC.id,
            result: Result.fail(refusal("This workspace has 3 of 3 public PRDs on Free.")),
            visibility: "public",
          }),
        ),
      );
      s.expect(byRole("alert")).toHaveText("This workspace has 3 of 3 public PRDs on Free.");
      s.expect(data("visibility", "private")).toHaveText(PRIVATE_LINE);
      s.click(byRole("button", { name: "Dismiss" }));
      s.expect(byRole("alert")).toBeAbsent();
      s.expect(byRole("button", { name: "Make public…" })).toExist();
    }),
  ),
);

// GUESTS, LEVELS AND REMOVING

it.effect("the guest form offers Can read and Can comment and nothing more", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atDialog(PRIVATE_DOC);
      const guestAccess = byRole("combobox", { name: "Guest access" });
      s.expect(inside(guestAccess, byRole("option"))).toHaveCount(2);
      s.expect(inside(guestAccess, byRole("option", { name: "Can read" }))).toExist();
      s.expect(inside(guestAccess, byRole("option", { name: "Can comment" }))).toExist();
      s.expect(inside(guestAccess, byRole("option", { name: "Can edit" }))).toBeAbsent();
      s.expect(inside(guestAccess, byRole("option", { name: "Can manage" }))).toBeAbsent();
    }),
  ),
);

it.effect("inviting a guest sends the address and level, and the invitation shows as waiting", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atDialog(PRIVATE_DOC, rosterOf([ADA]));
      s.expect(data("invitations")).toBeAbsent();
      s.type(byRole("textbox", { name: "Guest email" }), " ada.l@example.com ");
      s.change(byRole("combobox", { name: "Guest access" }), "comment");
      s.click(byRole("button", { name: "Invite a guest" }));
      const asked = InviteGuest.make({
        request: 2,
        access: "comment",
        document: PRIVATE_DOC.id,
        email: "ada.l@example.com",
      });
      s.expectExact(asked);
      s.expect(data("working")).toHaveText("Inviting ada.l@example.com...");
      s.expect(byRole("textbox", { name: "Guest email" })).toBeDisabled();
      const invited = invitationOf("inv_bbbbbbbbbbbb", "ada.l@example.com", "comment");
      s.resolve(
        asked,
        sharingMessage(
          SharingMessage.SettledInviteGuest({
            request: 2,
            document: PRIVATE_DOC.id,
            result: Result.succeed(invited),
          }),
        ),
      );
      s.expect(data("invitation", invited.id)).toHaveText(/ada.l@example.com, Can comment/u);
      s.expect(byRole("textbox", { name: "Guest email" })).toHaveValue("");
      s.expect(data("working")).toBeAbsent();
    }),
  ),
);

it.effect("a refused invitation says why in the API's words and keeps what was typed", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atDialog(PRIVATE_DOC, rosterOf([ADA]));
      s.type(byRole("textbox", { name: "Guest email" }), "mia@example.com");
      s.click(byRole("button", { name: "Invite a guest" }));
      s.resolve(
        InviteGuest.make({
          request: 2,
          access: "read",
          document: PRIVATE_DOC.id,
          email: "mia@example.com",
        }),
        sharingMessage(
          SharingMessage.SettledInviteGuest({
            request: 2,
            document: PRIVATE_DOC.id,
            result: Result.fail(refusal("Already a member. Set their access in Share.")),
          }),
        ),
      );
      s.expect(byRole("alert")).toHaveText("Already a member. Set their access in Share.");
      s.expect(byRole("textbox", { name: "Guest email" })).toHaveValue("mia@example.com");
    }),
  ),
);

it.effect(
  "a level menu sets the grant, Remove takes it away, and each asks for the list again",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atDialog(PRIVATE_DOC);
        s.change(byRole("combobox", { name: "Access of Mia" }), "edit");
        const setting = SetGrant.make({
          request: 2,
          access: "edit",
          document: PRIVATE_DOC.id,
          userId: "u_mia",
        });
        s.expectExact(setting);
        s.resolve(
          setting,
          sharingMessage(
            SharingMessage.SettledChangeGrant({
              request: 2,
              document: PRIVATE_DOC.id,
              result: Result.void,
            }),
          ),
        );
        s.expectExact(LoadAccess.make({ request: 3, document: PRIVATE_DOC.id }));
        s.resolve(
          LoadAccess.make({ request: 3, document: PRIVATE_DOC.id }),
          accessLoaded(
            PRIVATE_DOC.id,
            Result.succeed(
              rosterOf([ADA, personOf("u_mia", "Mia", "member", "edit", "invited"), GUS]),
            ),
            3,
          ),
        );
        s.expect(byRole("combobox", { name: "Access of Mia" })).toHaveValue("edit");

        s.click(byRole("button", { name: "Remove Gus" }));
        const removing = RemoveGrant.make({
          request: 4,
          document: PRIVATE_DOC.id,
          userId: "u_gus",
        });
        s.expectExact(removing);
        s.expect(data("working")).toHaveText("Removing Gus...");
        s.resolve(
          removing,
          sharingMessage(
            SharingMessage.SettledChangeGrant({
              request: 4,
              document: PRIVATE_DOC.id,
              result: Result.void,
            }),
          ),
        );
        s.resolve(
          LoadAccess.make({ request: 5, document: PRIVATE_DOC.id }),
          accessLoaded(
            PRIVATE_DOC.id,
            Result.succeed(rosterOf([ADA, personOf("u_mia", "Mia", "member", "edit", "invited")])),
            5,
          ),
        );
        s.expect(data("person", "u_gus")).toBeAbsent();
        s.expect(data("working")).toBeAbsent();
      }),
    ),
);

it.effect("the members' menu sets what everyone in the workspace has and the line follows it", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atDialog(PRIVATE_DOC);
      s.change(byRole("combobox", { name: "What everyone in Acme can do" }), "read");
      const setting = SetMemberAccess.make({
        request: 2,
        document: PRIVATE_DOC.id,
        memberAccess: "read",
      });
      s.expectExact(setting);
      s.expect(byRole("combobox", { name: "What everyone in Acme can do" })).toBeDisabled();
      s.resolve(
        setting,
        sharingMessage(
          SharingMessage.SettledSetMemberAccess({
            request: 2,
            document: PRIVATE_DOC.id,
            memberAccess: "read",
            result: Result.void,
          }),
        ),
      );
      s.expect(data("member-line")).toHaveText("Everyone in Acme can read.");
      s.resolve(
        LoadAccess.make({ request: 3, document: PRIVATE_DOC.id }),
        accessLoaded(PRIVATE_DOC.id, Result.succeed(ROSTER), 3),
      );
      // The reader holds what the dialog changed, so Share starts from it.
      s.click(byRole("button", { name: "Close" }));
      s.pipe(focused("share"));
      s.click(byRole("button", { name: "Share" }));
      s.pipe(focused("dialog"));
      s.resolve(
        LoadAccess.make({ request: 4, document: PRIVATE_DOC.id }),
        accessLoaded(
          PRIVATE_DOC.id,
          Result.succeed(Struct.assign(ROSTER, { memberAccess: "read" as const })),
          4,
        ),
      );
      s.expect(data("member-line")).toHaveText("Everyone in Acme can read.");
    }),
  ),
);

it.effect(
  "the dialog shows what the server holds when it opens, not the reader's earlier copy of the PRD",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        // The reader loaded a private PRD with edit for members; since then another manager made it public.
        const s = yield* atReader(PRIVATE_DOC, "manage");
        s.click(byRole("button", { name: "Share" }));
        s.pipe(focused("dialog"));
        s.resolve(
          LoadAccess.make({ request: 1, document: PRIVATE_DOC.id }),
          accessLoaded(
            PRIVATE_DOC.id,
            Result.succeed(
              Struct.assign(ROSTER, {
                memberAccess: "read" as const,
                visibility: "public" as const,
              }),
            ),
          ),
        );
        s.expect(data("visibility", "public")).toHaveText(PUBLIC_LINE);
        s.expect(byRole("button", { name: "Make private…" })).toExist();
        s.expect(byRole("button", { name: "Make public…" })).toBeAbsent();
        s.expect(data("member-line")).toHaveText("Everyone in Acme can read.");
      }),
    ),
);

it.effect(
  "a member the members' access gives nothing is listed with no access, and a manager can give them a level",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const pat = personOf("u_pat", "Pat", "member", "read", "member-access");
        const s = yield* atDialog(
          NO_MEMBER_ACCESS_DOC,
          rosterOf([ADA, OWEN, Struct.assign(pat, { access: "none" as const })]),
        );
        s.expect(data("member-line")).toHaveText(
          "Being in Acme gives no access to this PRD by itself.",
        );
        s.expect(data("person", "u_pat")).toHaveText(/Pat.*member.*Member access/u);
        s.expect(byRole("combobox", { name: "Access of Pat" })).toHaveValue("none");
        s.expect(
          inside(
            byRole("combobox", { name: "Access of Pat" }),
            byRole("option", { name: "No access" }),
          ),
        ).toExist();
        s.change(byRole("combobox", { name: "Access of Pat" }), "comment");
        s.expectExact(
          SetGrant.make({
            access: "comment",
            document: NO_MEMBER_ACCESS_DOC.id,
            request: 2,
            userId: "u_pat",
          }),
        );
        s.resolve(
          SetGrant.make({
            access: "comment",
            document: NO_MEMBER_ACCESS_DOC.id,
            request: 2,
            userId: "u_pat",
          }),
          sharingMessage(
            SharingMessage.SettledChangeGrant({
              document: NO_MEMBER_ACCESS_DOC.id,
              request: 2,
              result: Result.void,
            }),
          ),
        );
        s.expectExact(LoadAccess.make({ document: NO_MEMBER_ACCESS_DOC.id, request: 3 }));
        s.resolve(
          LoadAccess.make({ document: NO_MEMBER_ACCESS_DOC.id, request: 3 }),
          accessLoaded(
            NO_MEMBER_ACCESS_DOC.id,
            Result.succeed(
              rosterFor(
                NO_MEMBER_ACCESS_DOC,
                rosterOf([ADA, OWEN, Struct.assign(pat, { access: "comment" as const })]),
              ),
            ),
            3,
          ),
        );
        s.expect(byRole("combobox", { name: "Access of Pat" })).toHaveValue("comment");
      }),
    ),
);

it.effect(
  "the first step of making public names each thing that becomes public, and of making private each effect, in the words of the spec",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const publicStep = yield* atDialog(PRIVATE_DOC);
        publicStep.click(byRole("button", { name: "Make public…" }));
        const exposed = data("confirm", "public");
        Array.forEach(
          [
            /current text of the PRD/u,
            /comments, resolved ones included, and their authors' names/u,
            /spec, the tasks and their statuses/u,
            /earlier revisions, code, agent transcripts and repository access, and the people who have access/u,
          ],
          (words) => publicStep.expect(exposed).toHaveText(words),
        );
        const privateStep = yield* atDialog(PUBLIC_DOC);
        privateStep.click(byRole("button", { name: "Make private…" }));
        const effects = data("confirm", "private");
        Array.forEach(
          [
            /Signed-out visitors lose access at the next load/u,
            /leaves prddd's discovery and search at once/u,
            /search engines' caches, cannot be recalled at once/u,
          ],
          (words) => privateStep.expect(effects).toHaveText(words),
        );
      }),
    ),
);

// WHAT THE UPDATE DECIDES

const hostedOf = (model: Model) => Option.getOrThrow(model.maybeHosted);

const sharingOf = (model: Model) => hostedOf(model).sharing;

/** The viewer after Ada opened the PRD and its dialog, with this access to it. */
const dialogModel = (document: Document, access: string, roster: Roster = ROSTER): Model => {
  const start = init(Option.getOrThrow(urlFromString(`https://prddd.test${PATH}`))).model;
  const signed = update(start, signedIn(meOf([PERSONAL, ACME_ADMIN]))).model;
  const shown = update(
    signed,
    settledDocument(document.id, Result.succeed(viewOf(document, MARKDOWN, access))),
  ).model;
  const opened = update(shown, sharingMessage(SharingMessage.ClickedShare())).model;
  return access === "manage"
    ? update(opened, accessLoaded(document.id, Result.succeed(rosterFor(document, roster)))).model
    : opened;
};

/** An update test in the hosted build: its pure work, with the source stubbed for as long as it runs. */
const inHosted = (run: () => void) => inHostedBuild(Effect.sync(run));

/** The Commands an update asked for, as text that names each with its arguments: none when it asked for none. */
const commandsOf = (returned: { readonly commands?: ReadonlyArray<unknown> | undefined }) =>
  Array.map(
    Option.getOrElse(Option.fromUndefinedOr(returned.commands), () => []),
    globalThis.String,
  );

const named = (...commands: ReadonlyArray<unknown>) => Array.map(commands, globalThis.String);

it.effect.prop(
  "a guest's level can be set to read or comment and to nothing above, whatever level is asked for",
  [Access],
  ([access]) =>
    inHosted(() => {
      const model = dialogModel(PRIVATE_DOC, "manage");
      const returned = update(
        model,
        sharingMessage(SharingMessage.ChangedPersonAccess({ access, userId: GUS.userId })),
      );
      const isOffered = access === "read"; // Gus has "comment" already, so only "read" is a change.
      assert(commandsOf(returned)).toEqual(
        isOffered
          ? named(
              SetGrant.make({ access, document: PRIVATE_DOC.id, request: 2, userId: GUS.userId }),
            )
          : [],
      );
    }),
);

it.effect.prop(
  "a member's level is never set below what every member has, since it would change nothing",
  [Access],
  ([access]) =>
    inHosted(() => {
      // Everyone in Acme can edit, and Mia's grant is `manage`: only `edit` is a lower level that
      // still means something, and `read` and `comment` mean less than the members already have.
      const model = dialogModel(PRIVATE_DOC, "manage");
      const returned = update(
        model,
        sharingMessage(SharingMessage.ChangedPersonAccess({ access, userId: MIA.userId })),
      );
      assert(commandsOf(returned)).toEqual(
        access === "edit"
          ? named(
              SetGrant.make({ access, document: PRIVATE_DOC.id, request: 2, userId: MIA.userId }),
            )
          : [],
      );
    }),
);

it.effect.prop(
  "the guest form sends the address as typed, trimmed, and nothing for an address that is empty",
  [Schema.String],
  ([typed]) =>
    inHosted(() => {
      const typedModel = update(
        dialogModel(PRIVATE_DOC, "manage"),
        sharingMessage(SharingMessage.ChangedGuestEmail({ email: typed })),
      ).model;
      const returned = update(typedModel, sharingMessage(SharingMessage.SubmittedGuest()));
      const email = String.trim(typed);
      assert(commandsOf(returned)).toEqual(
        String.isNonEmpty(email)
          ? named(InviteGuest.make({ access: "read", document: PRIVATE_DOC.id, email, request: 2 }))
          : [],
      );
    }),
);

it.effect("only Make public in the second step asks for a PRD to be made public", () =>
  inHosted(() => {
    const model = dialogModel(PRIVATE_DOC, "manage");
    const others: ReadonlyArray<SharingMessage> = [
      SharingMessage.ClickedMakePublic(),
      SharingMessage.ClickedMakePrivate(),
      SharingMessage.ClickedCancelStep(),
      SharingMessage.ClickedConfirmPrivate(),
      SharingMessage.ClickedDismissRefusal(),
      SharingMessage.SubmittedGuest(),
    ];
    Array.forEach(others, (message) =>
      assert(
        Array.some(commandsOf(update(model, sharingMessage(message))), (command) =>
          String.startsWith("MakePublic")(command),
        ),
      ).toBe(false),
    );
    // Confirming without the first step is ignored too.
    assert(update(model, sharingMessage(SharingMessage.ClickedConfirmPublic()))).toEqual({ model });
    const first = update(model, sharingMessage(SharingMessage.ClickedMakePublic())).model;
    assert(
      commandsOf(update(first, sharingMessage(SharingMessage.ClickedConfirmPublic()))),
    ).toEqual(named(MakePublic.make({ document: PRIVATE_DOC.id, request: 2 })));
  }),
);

it.effect("what the dialog has no use for leaves the Model as it is", () =>
  inHosted(() => {
    const model = dialogModel(PRIVATE_DOC, "manage");
    const working = update(
      update(model, sharingMessage(SharingMessage.ClickedMakePublic())).model,
      sharingMessage(SharingMessage.ClickedConfirmPublic()),
    ).model;
    const elsewhere = "doc_zzzzzzzzzzzz";
    const ignored: ReadonlyArray<readonly [string, Model, SharingMessage]> = [
      [
        "an answer about another PRD",
        working,
        SharingMessage.SettledSetVisibility({
          document: elsewhere,
          request: 2,
          result: Result.void,
          visibility: "public",
        }),
      ],
      [
        "an answer to an earlier request, such as one a shut dialog sent",
        working,
        SharingMessage.SettledSetVisibility({
          document: PRIVATE_DOC.id,
          request: 1,
          result: Result.void,
          visibility: "public",
        }),
      ],
      [
        "an answer nobody asked for",
        model,
        SharingMessage.SettledSetVisibility({
          document: PRIVATE_DOC.id,
          request: 2,
          result: Result.void,
          visibility: "public",
        }),
      ],
      [
        "an invitation answer nobody asked for",
        model,
        SharingMessage.SettledInviteGuest({
          document: PRIVATE_DOC.id,
          request: 2,
          result: Result.succeed(invitationOf("inv_cccccccccccc", "x@example.com", "read")),
        }),
      ],
      [
        "a list for another PRD",
        model,
        SharingMessage.SettledLoadAccess({
          document: elsewhere,
          request: 1,
          result: Result.succeed(ROSTER),
        }),
      ],
      [
        "a list nobody asked for again",
        model,
        SharingMessage.SettledLoadAccess({
          document: PRIVATE_DOC.id,
          request: 2,
          result: Result.succeed(ROSTER),
        }),
      ],
      ["a request while one is out", working, SharingMessage.ClickedMakePrivate()],
      ["Close while a request is out", working, SharingMessage.ClickedClose()],
      ["a click on Make private… for a private PRD", model, SharingMessage.ClickedMakePrivate()],
      [
        "a level for someone who is not listed",
        model,
        SharingMessage.ChangedPersonAccess({ access: "read", userId: "u_nobody" }),
      ],
      [
        "a level for an owner",
        model,
        SharingMessage.ChangedPersonAccess({ access: "read", userId: OWEN.userId }),
      ],
      [
        "Remove for a member whose level is the members'",
        model,
        SharingMessage.ClickedRemovePerson({ userId: NORA.userId }),
      ],
      ["Remove for an admin", model, SharingMessage.ClickedRemovePerson({ userId: ADA.userId })],
      [
        "the members' level it already has",
        model,
        SharingMessage.ChangedMemberAccess({ memberAccess: "edit" }),
      ],
    ];
    Array.forEach(ignored, ([label, start, message]) =>
      expect([label, update(start, sharingMessage(message))]).toEqual([label, { model: start }]),
    );
    // Nothing is open, so nothing answers.
    const closed = update(model, sharingMessage(SharingMessage.ClickedClose())).model;
    assert(Dialog.guards.Closed(sharingOf(closed).dialog)).toBe(true);
    assert(update(closed, accessLoaded(PRIVATE_DOC.id, Result.succeed(ROSTER)))).toEqual({
      model: closed,
    });
    assert(update(closed, sharingMessage(SharingMessage.ClickedConfirmPublic()))).toEqual({
      model: closed,
    });
  }),
);

it.effect(
  "after a change the list is asked for again, nothing else starts until its own answer, and a person who lost their access leaves the dialog",
  () =>
    inHosted(() => {
      const model = dialogModel(PRIVATE_DOC, "manage");
      const changing = update(
        model,
        sharingMessage(SharingMessage.ChangedPersonAccess({ access: "read", userId: GUS.userId })),
      );
      assert(commandsOf(changing)).toEqual(
        named(
          SetGrant.make({
            access: "read",
            document: PRIVATE_DOC.id,
            request: 2,
            userId: GUS.userId,
          }),
        ),
      );
      const changed = update(
        changing.model,
        sharingMessage(
          SharingMessage.SettledChangeGrant({
            document: PRIVATE_DOC.id,
            request: 2,
            result: Result.void,
          }),
        ),
      );
      assert(commandsOf(changed)).toEqual(
        named(LoadAccess.make({ document: PRIVATE_DOC.id, request: 3 })),
      );

      // While the list is on its way nothing can start, however it is asked.
      const blocked: ReadonlyArray<SharingMessage> = [
        SharingMessage.ChangedGuestEmail({ email: "a@example.com" }),
        SharingMessage.SubmittedGuest(),
        SharingMessage.ClickedMakePublic(),
        SharingMessage.ChangedMemberAccess({ memberAccess: "read" }),
        SharingMessage.ChangedPersonAccess({ access: "edit", userId: MIA.userId }),
        SharingMessage.ClickedRemovePerson({ userId: GUS.userId }),
        // The dialog stays until the list answers: a refusal of it may say the access is gone.
        SharingMessage.ClickedClose(),
      ];
      Array.forEach(blocked, (message) =>
        expect(update(changed.model, sharingMessage(message))).toEqual({ model: changed.model }),
      );
      // And only the answer to that request ends the wait, not an earlier one.
      Array.forEach([1, 2], (request) =>
        expect(
          update(changed.model, accessLoaded(PRIVATE_DOC.id, Result.succeed(ROSTER), request)),
        ).toEqual({
          model: changed.model,
        }),
      );
      const listed = update(
        changed.model,
        accessLoaded(PRIVATE_DOC.id, Result.succeed(rosterOf([ADA])), 3),
      );
      const shown = sharingOf(listed.model).dialog;
      assert(Dialog.guards.Open(shown) && Step.guards.Idle(shown.step)).toBe(true);
      assert(Dialog.guards.Open(shown) ? shown.maybeRoster : Option.none()).toEqual(
        Option.some(rosterOf([ADA])),
      );

      // A refusal of the list, from a person who just lowered their own level, ends the dialog and
      // asks for the PRD again, so the reader holds the access they have now.
      const lost = update(
        changed.model,
        accessLoaded(PRIVATE_DOC.id, Result.fail(refusal("Not available.", 403)), 3),
      );
      assert(Dialog.guards.Closed(sharingOf(lost.model).dialog)).toBe(true);
      assert(commandsOf(lost)).toEqual(named(LoadDocument.make({ document: PRIVATE_DOC.id })));
      // The reader waits for the PRD, so what comes back is what it shows: with `edit`, Share has
      // no list to ask for and no controls.
      assert(Opened.guards.Loading(hostedOf(lost.model).documents.opened)).toBe(true);
      const reloaded = update(
        lost.model,
        settledDocument(PRIVATE_DOC.id, Result.succeed(viewOf(PRIVATE_DOC, MARKDOWN, "edit"))),
      );
      const reader = hostedOf(reloaded.model).documents.opened;
      assert(Opened.guards.Shown(reader) ? reader.view.access : "none").toBe("edit");
      const reopened = update(reloaded.model, sharingMessage(SharingMessage.ClickedShare()));
      assert(commandsOf(reopened)).toEqual(named(FocusSharing.make({ target: "dialog" })));
      const readOnly = sharingOf(reopened.model).dialog;
      assert(Dialog.guards.Open(readOnly) && Option.isNone(readOnly.maybeRoster)).toBe(true);
      // Any other refusal keeps the dialog and says why.
      const failed = update(
        changed.model,
        accessLoaded(PRIVATE_DOC.id, Result.fail(refusal("Something went wrong.", 500)), 3),
      );
      const refused = sharingOf(failed.model).dialog;
      assert(Dialog.guards.Open(refused) && Step.guards.Refused(refused.step)).toBe(true);
    }),
);

it.effect("the dialog of a member without manage cannot change anything", () =>
  inHosted(() => {
    const model = dialogModel(PRIVATE_DOC, "edit");
    assert(Dialog.guards.Open(sharingOf(model).dialog)).toBe(true);
    const messages: ReadonlyArray<SharingMessage> = [
      SharingMessage.ClickedMakePublic(),
      SharingMessage.ChangedMemberAccess({ memberAccess: "none" }),
      SharingMessage.ChangedGuestEmail({ email: "a@example.com" }),
      SharingMessage.SubmittedGuest(),
      SharingMessage.ClickedRemovePerson({ userId: GUS.userId }),
    ];
    Array.forEach(messages, (message) =>
      assert(update(model, sharingMessage(message))).toEqual({ model }),
    );
  }),
);

it.effect("another address shuts the dialog, and the same address leaves it open", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atDialog(PRIVATE_DOC);
      s.expect(dialog).toExist();
      // The same address, as the browser reports it after a Back that went nowhere, keeps it.
      s.pipe(followed(PATH));
      s.pipe(remembered(ACME.id));
      s.expect(dialog).toExist();
      s.pipe(followed(`/w/${ACME.id}`));
      s.resolve(PushUrl.make({ path: `/w/${ACME.id}` }), completed);
      s.pipe(remembered(ACME.id));
      s.resolve(
        LoadWorkspace.make({ filter: "", workspace: ACME.id }),
        workspaceLoaded(ACME.id, Result.succeed(loadedOf([PRIVATE_DOC]))),
      );
      s.expect(dialog).toBeAbsent();
    }),
  ),
);

// THE CALLS TO THE SERVER

interface Sent {
  readonly body: string;
  readonly method: string;
  readonly url: string;
}

const textOf = (body: unknown): string =>
  Predicate.isUint8Array(body) ? new TextDecoder().decode(body) : globalThis.String(body);

/** A server that answers each request with `reply`, and the requests it got. */
const serving = (reply: () => Response) => {
  const requests: Array<Sent> = [];
  vi.stubGlobal("location", new URL("https://prddd.test/"));
  vi.stubGlobal("fetch", (url: URL | string, options: RequestInit = {}) => {
    requests.push({
      body: Predicate.isNullish(options.body) ? "" : textOf(options.body),
      method: Option.getOrElse(Option.fromNullishOr(options.method), () => "GET"),
      url: globalThis.String(url),
    });
    return Promise.resolve(reply());
  });
  return requests;
};

const unstubbed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.ensuring(
    effect,
    Effect.sync(() => vi.unstubAllGlobals()),
  );

const running = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
  Effect.provide(effect, FetchHttpClient.layer);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const json = (body: unknown, status = 200) =>
  new Response(encodeJson(body), { headers: { "content-type": "application/json" }, status });

const GUEST_INVITATION = {
  access: "read",
  documentId: PRIVATE_DOC.id,
  email: "hopper@example.com",
  expiresAt: "2026-12-06T10:00:00.000Z",
  id: "inv_aaaaaaaaaaaa",
  invitedBy: "u_ada",
  kind: "document",
  status: "pending",
  workspaceId: ACME.id,
};

const ACCESS_REPLY = {
  invitations: [GUEST_INVITATION],
  memberAccess: "edit",
  people: [GUS],
  visibility: "private",
};

it.effect("the access list is read from the PRD's access route and decoded", () =>
  unstubbed(
    Effect.gen(function* () {
      const requests = serving(() => json(ACCESS_REPLY));
      const roster = yield* running(fetchAccess(PRIVATE_DOC.id));
      assert(requests).toEqual([
        {
          body: "",
          method: "GET",
          url: `https://prddd.test/api/documents/${PRIVATE_DOC.id}/access`,
        },
      ]);
      assert(roster.people).toEqual([GUS]);
      assert(Array.map(roster.invitations, (invitation) => invitation.id)).toEqual([
        "inv_aaaaaaaaaaaa",
      ]);
    }),
  ),
);

it.effect(
  "making a PRD public says the explanation was acknowledged, and making it private does not",
  () =>
    unstubbed(
      Effect.gen(function* () {
        const requests = serving(() => json({}));
        yield* running(makePublic(PRIVATE_DOC.id));
        yield* running(makePrivate(PRIVATE_DOC.id));
        const url = `https://prddd.test/api/documents/${PRIVATE_DOC.id}/visibility`;
        assert(
          Array.map(requests, ({ body, method, url: at }) => [method, at, decodeJson(body)]),
        ).toEqual([
          ["PATCH", url, { acknowledged: true, visibility: "public" }],
          ["PATCH", url, { visibility: "private" }],
        ]);
      }),
    ),
);

it.effect("the guest and member routes carry their bodies on the paths the spec gives", () =>
  unstubbed(
    Effect.gen(function* () {
      const requests = serving(() => json(GUEST_INVITATION));
      const invitation = yield* running(inviteGuest(PRIVATE_DOC.id, "hopper@example.com", "read"));
      yield* running(setMemberAccess(PRIVATE_DOC.id, "comment"));
      yield* running(setGrant(PRIVATE_DOC.id, "u_mia", "edit"));
      yield* running(removeGrant(PRIVATE_DOC.id, "u_mia"));
      const base = `https://prddd.test/api/documents/${PRIVATE_DOC.id}`;
      assert(invitation.email).toBe("hopper@example.com");
      assert(
        Array.map(requests, ({ body, method, url }) => [
          method,
          url,
          body === "" ? null : decodeJson(body),
        ]),
      ).toEqual([
        ["POST", `${base}/invitations`, { access: "read", email: "hopper@example.com" }],
        ["PUT", `${base}/member-access`, { memberAccess: "comment" }],
        ["PUT", `${base}/grants/u_mia`, { access: "edit" }],
        ["DELETE", `${base}/grants/u_mia`, null],
      ]);
    }),
  ),
);

it.effect.prop(
  "a user's ID is encoded in the grant's path, whatever it holds",
  [Schema.NonEmptyArray(Schema.Literals(["a", "B", "7", "/", "?", "#", "%", " ", "é", "@", "+"]))],
  ([characters]) =>
    unstubbed(
      Effect.gen(function* () {
        const userId = Array.join(characters, "");
        const requests = serving(() => json({}));
        yield* running(removeGrant(PRIVATE_DOC.id, userId));
        assert(Array.map(requests, ({ url }) => url)).toEqual([
          `https://prddd.test/api/documents/${PRIVATE_DOC.id}/grants/${encodeURIComponent(userId)}`,
        ]);
      }),
    ),
);

it.effect("a refusal keeps its status and the API's own words", () =>
  unstubbed(
    Effect.gen(function* () {
      serving(() =>
        json(
          { code: "limit-reached", message: "This workspace has 3 of 3 public PRDs on Free." },
          403,
        ),
      );
      const refused = yield* Effect.flip(running(makePublic(PRIVATE_DOC.id)));
      assert(refused).toEqual({
        message: "This workspace has 3 of 3 public PRDs on Free.",
        status: 403,
      });
      const missing = yield* Effect.flip(running(fetchAccess(PRIVATE_DOC.id)));
      assert(missing.status).toBe(403);
    }),
  ),
);
