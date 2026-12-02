import { it } from "@effect/vitest";
import { HtmlScene } from "@effect/ui/html/testing";
import { Array, Effect, Option, Result, Schema, Struct } from "effect";
import { expect } from "vitest";

import { Viewer } from "../../src/app.ts";
import { REMOVE_QUESTION } from "../../src/hosted/view/membersView.ts";
import { SettingsMessage } from "../../src/hosted/settings.ts";
import {
  AcceptInvitation,
  ChangeMemberRole,
  InviteMember,
  LoadAgents,
  LoadInvitation,
  LoadMembers,
  RemoveMember,
  RevokeInvitation,
  settingsMessage,
} from "../../src/hosted/settingsUpdate.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { init } from "../../src/init.ts";
import { Message, hostedMessage } from "../../src/message.ts";
import { LoadUrl, PushUrl } from "../../src/route.ts";
import { update } from "../../src/update.ts";
import { UrlRequest, urlFromString } from "../../src/url.ts";
import { byRole, data, sent, type ViewerSteps } from "../fixtures.ts";
import {
  ACME_ADMIN,
  ACME_MEMBER,
  ACME_OWNER,
  ADA,
  ADA_OWNER,
  GRACE,
  MIA,
  MIA_ADMIN,
  OWEN,
  WORKSPACE_OFFER,
  agentsLoaded,
  invitationOf,
  membersEntitlements,
  membersLoaded,
  refusal,
  rosterOf,
} from "./settingsSupport.ts";
import { ACME, PERSONAL, inHostedBuild, meOf, signedIn, signedOut } from "./support.ts";

const completed = Message.CompletedNavigation();

const MEMBERS_PATH = `/settings/w/${ACME.id}/members`;
const AGENTS_PATH = `/settings/w/${ACME.id}/agents`;

/** The browser stored the workspace a person opened. */
const remembered = (id: string) => (s: ViewerSteps) =>
  s.resolve(
    RememberWorkspace.make({ id }),
    hostedMessage(HostedMessage.CompletedRememberWorkspace()),
  );

/** A click on an anchor of the page, as the address subscription sends it. */
const followed = (path: string) =>
  sent(
    Message.ClickedLink({
      request: UrlRequest.Internal({ url: { hash: "", pathname: path, search: "" } }),
    }),
  );

/** Ada, in Acme with `workspace`'s role, opens the Members page, which answers with `roster`. */
const atMembers = (workspace: typeof ACME_ADMIN, roster: ReturnType<typeof rosterOf>) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, {
      maybeUrl: urlFromString(`https://prddd.test${MEMBERS_PATH}`),
    });
    s.resolve(LoadMe, signedIn(meOf([PERSONAL, workspace])));
    s.pipe(remembered(ACME.id));
    s.resolve(
      LoadMembers.make({ isManager: workspace.role !== "member", workspace: ACME.id }),
      membersLoaded(ACME.id, Result.succeed(roster)),
    );
    return s;
  });

/** Opens another settings page and comes back, which asks for the page again. */
const reopened = (roster: ReturnType<typeof rosterOf>) => (s: ViewerSteps) => {
  s.pipe(followed(AGENTS_PATH));
  s.resolve(PushUrl.make({ path: AGENTS_PATH }), completed);
  s.pipe(remembered(ACME.id));
  s.resolve(
    LoadAgents.make({ workspace: ACME.id }),
    agentsLoaded(
      ACME.id,
      Result.succeed({
        agents: [],
        documents: [],
        documentsError: Option.none(),
        members: roster.members,
      }),
    ),
  );
  s.pipe(followed(MEMBERS_PATH));
  s.resolve(PushUrl.make({ path: MEMBERS_PATH }), completed);
  s.pipe(remembered(ACME.id));
  s.resolve(
    LoadMembers.make({ isManager: true, workspace: ACME.id }),
    membersLoaded(ACME.id, Result.succeed(roster)),
  );
};

// INVITING, REMOVING AND CHANGING ROLES

it.effect(
  "an admin invites an email and it shows as pending; once the colleague accepts, the page shows them as a member; Remove asks first and then removes the row",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const before = rosterOf([ADA, OWEN, MIA]);
        const s = yield* atMembers(ACME_ADMIN, before);
        s.expect(byRole("heading", { name: "Members" })).toExist();
        s.expect(data("member", MIA.userId)).toHaveText(/Mia/u);
        s.expect(data("member", MIA.userId)).toHaveText(/mia@example.com/u);

        // A manager's own row and an owner's are not theirs to change.
        s.expect(byRole("combobox", { name: "Role of Mia" })).toExist();
        s.expect(byRole("combobox", { name: "Role of Ada" })).toBeAbsent();
        s.expect(byRole("combobox", { name: "Role of Owen" })).toBeAbsent();
        s.expect(byRole("button", { name: "Remove Owen" })).toBeAbsent();
        s.expect(byRole("button", { name: "Remove Ada" })).toBeAbsent();

        // The invitation goes out with the role chosen, and shows as pending.
        s.type(byRole("textbox", { name: "Email to invite" }), " grace@example.com ");
        s.change(byRole("combobox", { name: "Role of the invitation" }), "admin");
        s.click(byRole("button", { name: "Invite by email" }));
        s.expectExact(
          InviteMember.make({ email: "grace@example.com", role: "admin", workspace: ACME.id }),
        );
        s.expect(data("working")).toHaveText("Inviting grace@example.com...");
        // The draft cannot change while the request is out, so the answer clears what was sent.
        s.expect(byRole("textbox", { name: "Email to invite" })).toBeDisabled();
        const invited = invitationOf("inv_aaaaaaaaaaaa", "grace@example.com", "admin");
        s.resolve(
          InviteMember.make({ email: "grace@example.com", role: "admin", workspace: ACME.id }),
          settingsMessage(
            SettingsMessage.SettledInviteMember({
              result: Result.succeed(invited),
              workspace: ACME.id,
            }),
          ),
        );
        s.expect(data("working")).toBeAbsent();
        s.expect(data("invitation", invited.id)).toHaveText(/grace@example.com/u);
        s.expect(data("invitation", invited.id)).toHaveText(/Pending, as admin/u);
        s.expect(byRole("textbox", { name: "Email to invite" })).toHaveValue("");
        s.resolve(
          LoadMembers.make({ isManager: true, workspace: ACME.id }),
          membersLoaded(ACME.id, Result.succeed(rosterOf([ADA, OWEN, MIA], [invited]))),
        );

        // Grace accepts from her own browser: the next time the page opens she is a member.
        const after = rosterOf([ADA, OWEN, MIA, GRACE]);
        s.pipe(reopened(after));
        s.expect(data("member", "u_grace")).toHaveText(/Grace/u);
        s.expect(data("invitation", invited.id)).toBeAbsent();
        s.expect(data("invitations")).toBeAbsent();

        // "Remove" asks first, and sends nothing until it is confirmed.
        s.click(byRole("button", { name: "Remove Mia" }));
        s.expect(data("remove-question")).toHaveText(new RegExp(REMOVE_QUESTION, "u"));
        s.expectNone();
        s.click(byRole("button", { name: "Cancel" }));
        s.expect(data("remove-question")).toBeAbsent();
        s.expect(data("member", MIA.userId)).toExist();
        s.expectNone();
        s.click(byRole("button", { name: "Remove Mia" }));
        s.click(byRole("button", { name: "Remove member" }));
        s.expectExact(RemoveMember.make({ userId: MIA.userId, workspace: ACME.id }));
        s.resolve(
          RemoveMember.make({ userId: MIA.userId, workspace: ACME.id }),
          settingsMessage(
            SettingsMessage.SettledRemoveMember({
              result: Result.void,
              userId: MIA.userId,
              workspace: ACME.id,
            }),
          ),
        );
        s.expect(data("member", MIA.userId)).toBeAbsent();
        s.expect(data("remove-question")).toBeAbsent();
        s.resolve(
          LoadMembers.make({ isManager: true, workspace: ACME.id }),
          membersLoaded(
            ACME.id,
            Result.succeed(
              rosterOf(Array.filter(after.members, (member) => member.userId !== MIA.userId)),
            ),
          ),
        );
        s.expect(data("member", MIA.userId)).toBeAbsent();
        s.expect(data("member", "u_grace")).toExist();
      }),
    ),
);

it.effect("a role menu changes a member's role, and the row shows the role the server kept", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atMembers(ACME_ADMIN, rosterOf([ADA, OWEN, MIA]));
      s.change(byRole("combobox", { name: "Role of Mia" }), "admin");
      s.expectExact(
        ChangeMemberRole.make({ role: "admin", userId: MIA.userId, workspace: ACME.id }),
      );
      s.resolve(
        ChangeMemberRole.make({ role: "admin", userId: MIA.userId, workspace: ACME.id }),
        settingsMessage(
          SettingsMessage.SettledChangeMemberRole({
            result: Result.succeed(MIA_ADMIN),
            workspace: ACME.id,
          }),
        ),
      );
      s.expect(byRole("combobox", { name: "Role of Mia" })).toHaveValue("admin");
      s.resolve(
        LoadMembers.make({ isManager: true, workspace: ACME.id }),
        membersLoaded(ACME.id, Result.succeed(rosterOf([ADA, OWEN, MIA_ADMIN]))),
      );
    }),
  ),
);

it.effect("an admin can give admin or member, an owner can give owner as well", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const asAdmin = yield* atMembers(ACME_ADMIN, rosterOf([ADA, OWEN, MIA]));
      asAdmin.expect(byRole("option", { name: "owner" })).toBeAbsent();
      asAdmin.expect(byRole("option", { name: "admin" })).toExist();
    }),
  ),
);

it.effect("an owner may change another owner's role and remove them", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atMembers(ACME_OWNER, rosterOf([ADA_OWNER, OWEN, MIA]));
      s.expect(byRole("combobox", { name: "Role of Owen" })).toExist();
      s.expect(byRole("button", { name: "Remove Owen" })).toExist();
      s.expect(byRole("option", { name: "owner" })).toExist();
    }),
  ),
);

it.effect("a pending invitation is revoked with Revoke and leaves the list", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const invited = invitationOf("inv_aaaaaaaaaaaa", "grace@example.com", "member");
      const s = yield* atMembers(ACME_ADMIN, rosterOf([ADA, OWEN, MIA], [invited]));
      s.expect(data("invitation", invited.id)).toHaveText(/Pending, as member/u);
      s.click(byRole("button", { name: "Revoke the invitation to grace@example.com" }));
      s.expectExact(RevokeInvitation.make({ id: invited.id, workspace: ACME.id }));
      s.resolve(
        RevokeInvitation.make({ id: invited.id, workspace: ACME.id }),
        settingsMessage(
          SettingsMessage.SettledRevokeInvitation({
            id: invited.id,
            result: Result.void,
            workspace: ACME.id,
          }),
        ),
      );
      s.expect(data("invitation", invited.id)).toBeAbsent();
      s.resolve(
        LoadMembers.make({ isManager: true, workspace: ACME.id }),
        membersLoaded(ACME.id, Result.succeed(rosterOf([ADA, OWEN, MIA]))),
      );
    }),
  ),
);

it.effect("a refusal is shown in the API's own words, and Dismiss clears it", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atMembers(ACME_ADMIN, rosterOf([ADA, OWEN, MIA]));
      s.type(byRole("textbox", { name: "Email to invite" }), "mia@example.com");
      s.click(byRole("button", { name: "Invite by email" }));
      s.resolve(
        InviteMember.make({ email: "mia@example.com", role: "member", workspace: ACME.id }),
        settingsMessage(
          SettingsMessage.SettledInviteMember({
            result: Result.fail(refusal("Already a member.")),
            workspace: ACME.id,
          }),
        ),
      );
      s.expect(byRole("alert")).toHaveText("Already a member.");
      // The address stays, to be corrected.
      s.expect(byRole("textbox", { name: "Email to invite" })).toHaveValue("mia@example.com");
      s.click(byRole("button", { name: "Dismiss" }));
      s.expect(data("refused")).toBeAbsent();
    }),
  ),
);

// THE LIMIT

const count = Schema.Int.check(Schema.isBetween({ maximum: 40, minimum: 0 }));

it.effect.prop(
  "when every seat is taken, Invite by email opens a note naming the limit, with Upgrade for an owner, and sends nothing",
  [count, count],
  ([allowed, over]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const used = allowed + over;
        const s = yield* atMembers(
          ACME_OWNER,
          rosterOf([ADA_OWNER, MIA], [], Option.some(membersEntitlements(allowed, used))),
        );
        s.type(byRole("textbox", { name: "Email to invite" }), "grace@example.com");
        s.click(byRole("button", { name: "Invite by email" }));
        s.expect(data("limit-text")).toHaveText(
          `This workspace has ${used} of ${allowed} members on Free.`,
        );
        s.expect(byRole("link", { name: "Upgrade" })).toHaveAttribute(
          "href",
          `/settings/w/${ACME.id}/billing`,
        );
        s.expectNone();
        s.click(byRole("button", { name: "Dismiss" }));
        s.expect(data("limit-note")).toBeAbsent();
      }),
    ),
);

it.effect(
  "an admin sees the limit note without Upgrade, and so does an owner where billing is off",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const asAdmin = yield* atMembers(
          ACME_ADMIN,
          rosterOf([ADA, MIA], [], Option.some(membersEntitlements(2, 2))),
        );
        asAdmin.type(byRole("textbox", { name: "Email to invite" }), "grace@example.com");
        asAdmin.click(byRole("button", { name: "Invite by email" }));
        asAdmin.expect(data("limit-text")).toHaveText("This workspace has 2 of 2 members on Free.");
        asAdmin.expect(byRole("link", { name: "Upgrade" })).toBeAbsent();
        const unbilled = yield* atMembers(
          ACME_OWNER,
          rosterOf([ADA_OWNER, MIA], [], Option.some(membersEntitlements(2, 2, "off"))),
        );
        unbilled.type(byRole("textbox", { name: "Email to invite" }), "grace@example.com");
        unbilled.click(byRole("button", { name: "Invite by email" }));
        unbilled.expect(data("limit-note")).toExist();
        unbilled.expect(byRole("link", { name: "Upgrade" })).toBeAbsent();
      }),
    ),
);

it.effect(
  "while the seats are not all taken, Invite by email asks for the invitation and no note opens",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atMembers(
          ACME_ADMIN,
          rosterOf([ADA, MIA], [], Option.some(membersEntitlements(null, 2))),
        );
        s.type(byRole("textbox", { name: "Email to invite" }), "grace@example.com");
        s.click(byRole("button", { name: "Invite by email" }));
        s.expect(data("limit-note")).toBeAbsent();
        s.resolve(
          InviteMember.make({ email: "grace@example.com", role: "member", workspace: ACME.id }),
          settingsMessage(
            SettingsMessage.SettledInviteMember({
              result: Result.fail(refusal("Nope.", 409)),
              workspace: ACME.id,
            }),
          ),
        );
      }),
    ),
);

// WHO SEES WHAT

it.effect(
  "a member sees the list read-only: no invitation form, role menu, Remove or invitations",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atMembers(ACME_MEMBER, rosterOf([ADA, OWEN, MIA]));
        s.expect(data("member", ADA.userId)).toHaveText(/admin/u);
        s.expect(data("member", OWEN.userId)).toHaveText(/owner/u);
        s.expect(data("invite")).toBeAbsent();
        s.expect(byRole("button", { name: "Invite by email" })).toBeAbsent();
        s.expect(byRole("combobox")).toBeAbsent();
        s.expect(byRole("button", { name: "Remove Mia" })).toBeAbsent();
        s.expect(data("invitations")).toBeAbsent();
      }),
    ),
);

it.effect("the personal workspace has no invitation form: it has one member", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, {
        maybeUrl: urlFromString(`https://prddd.test/settings/w/${PERSONAL.id}/members`),
      });
      s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
      s.pipe(remembered(PERSONAL.id));
      s.resolve(
        LoadMembers.make({ isManager: false, workspace: PERSONAL.id }),
        membersLoaded(PERSONAL.id, Result.succeed(rosterOf([ADA]))),
      );
      s.expect(data("personal")).toExist();
      s.expect(data("invite")).toBeAbsent();
    }),
  ),
);

it.effect(
  "a guest, whom the API answers with a 404, sees Not available, and a failed load says why",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const guest = yield* HtmlScene.make(Viewer, {
          maybeUrl: urlFromString(`https://prddd.test${MEMBERS_PATH}`),
        });
        guest.resolve(LoadMe, signedIn(meOf([PERSONAL, ACME_MEMBER])));
        guest.pipe(remembered(ACME.id));
        guest.expect(data("loading")).toHaveText("Loading the members...");
        guest.resolve(
          LoadMembers.make({ isManager: false, workspace: ACME.id }),
          membersLoaded(ACME.id, Result.fail(refusal("Not found.", 404))),
        );
        guest.expect(byRole("heading", { name: "Not available" })).toExist();
        guest.expect(data("members")).toBeAbsent();
      }),
    ),
);

it.effect("a workspace the person is not in is not one of theirs, and nothing is asked for", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, {
        maybeUrl: urlFromString("https://prddd.test/settings/w/w_zzzzzzzzzzzz/members"),
      });
      s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
      s.expect(data("screen", "workspace-missing")).toHaveText(
        /That workspace is not one of yours\./u,
      );
      s.expectNone();
    }),
  ),
);

it.effect("another failure is shown with the API's words", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, {
        maybeUrl: urlFromString(`https://prddd.test${MEMBERS_PATH}`),
      });
      s.resolve(LoadMe, signedIn(meOf([PERSONAL, ACME_ADMIN])));
      s.pipe(remembered(ACME.id));
      s.resolve(
        LoadMembers.make({ isManager: true, workspace: ACME.id }),
        membersLoaded(ACME.id, Result.fail(refusal("HTTP 500", 500))),
      );
      s.expect(byRole("alert")).toHaveText("The members did not load: HTTP 500");
    }),
  ),
);

// THE INVITATION PAGE

const INVITE_PATH = "/invite/tok_abc123";

const atInvitation = Effect.gen(function* () {
  const s = yield* HtmlScene.make(Viewer, {
    maybeUrl: urlFromString(`https://prddd.test${INVITE_PATH}`),
  });
  s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
  return s;
});

const offered = (result: Parameters<typeof SettingsMessage.SettledLoadInvitation>[0]["result"]) =>
  settingsMessage(SettingsMessage.SettledLoadInvitation({ result, token: "tok_abc123" }));

it.effect(
  "signed out, the invitation page asks the person to sign in first and loads nothing",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Viewer, {
          maybeUrl: urlFromString(`https://prddd.test${INVITE_PATH}`),
        });
        s.resolve(LoadMe, signedOut(["email"]));
        s.expect(data("invite-sign-in")).toHaveText(/Sign in to see this invitation/u);
        s.expect(data("sign-in")).toExist();
        s.expect(byRole("button", { name: "Accept" })).toBeAbsent();
        s.expectNone();
      }),
    ),
);

it.effect(
  "after sign-in the page shows what the invitation grants, and Accept joins and goes to the workspace",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atInvitation;
        s.expect(data("loading")).toHaveText("Loading the invitation...");
        s.resolve(
          LoadInvitation.make({ token: "tok_abc123" }),
          offered(Result.succeed(WORKSPACE_OFFER)),
        );
        s.expect(data("offer")).toHaveText("You are invited to join Acme as a member.");
        s.click(byRole("button", { name: "Accept" }));
        s.expectExact(AcceptInvitation.make({ token: "tok_abc123" }));
        s.expect(byRole("button", { name: "Accept" })).toHaveAttribute("disabled");
        s.resolve(
          AcceptInvitation.make({ token: "tok_abc123" }),
          settingsMessage(
            SettingsMessage.SettledAcceptInvitation({ result: Result.void, token: "tok_abc123" }),
          ),
        );
        s.expect(data("accepted")).toHaveText(/You joined Acme\./u);
        s.expect(byRole("link", { name: "Open it" })).toHaveAttribute("href", `/w/${ACME.id}`);
        // `/api/me` does not list the new workspace yet, so the page is loaded again at it.
        s.resolve(LoadUrl.make({ href: `/w/${ACME.id}` }), completed);
      }),
    ),
);

it.effect("a document invitation says what it lets the person do, and leads to that PRD", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atInvitation;
      s.resolve(
        LoadInvitation.make({ token: "tok_abc123" }),
        offered(
          Result.succeed({
            access: "comment",
            documentId: "doc_cccccccccccc",
            documentTitle: "Roadmap",
            kind: "document",
            workspaceId: ACME.id,
            workspaceName: "Acme",
          }),
        ),
      );
      s.expect(data("offer")).toHaveText(
        'You are invited to read and comment on "Roadmap" in Acme.',
      );
      s.click(byRole("button", { name: "Accept" }));
      s.resolve(
        AcceptInvitation.make({ token: "tok_abc123" }),
        settingsMessage(
          SettingsMessage.SettledAcceptInvitation({ result: Result.void, token: "tok_abc123" }),
        ),
      );
      s.expect(byRole("link", { name: "Open it" })).toHaveAttribute(
        "href",
        `/w/${ACME.id}/d/doc_cccccccccccc-roadmap`,
      );
      s.resolve(LoadUrl.make({ href: `/w/${ACME.id}/d/doc_cccccccccccc-roadmap` }), completed);
    }),
  ),
);

it.effect("any refusal is shown in the API's own words, and Accept can be tried again", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atInvitation;
      s.resolve(
        LoadInvitation.make({ token: "tok_abc123" }),
        offered(Result.succeed(WORKSPACE_OFFER)),
      );
      s.click(byRole("button", { name: "Accept" }));
      s.resolve(
        AcceptInvitation.make({ token: "tok_abc123" }),
        settingsMessage(
          SettingsMessage.SettledAcceptInvitation({
            result: Result.fail(refusal("This invitation was sent to another address.")),
            token: "tok_abc123",
          }),
        ),
      );
      s.expect(data("refused")).toHaveText("This invitation was sent to another address.");
      s.expect(byRole("button", { name: "Accept" })).toHaveAttribute("disabled", false);
      s.expect(data("accepted")).toBeAbsent();
    }),
  ),
);

it.effect("an invitation that cannot be read says why and offers no Accept", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atInvitation;
      s.resolve(
        LoadInvitation.make({ token: "tok_abc123" }),
        offered(Result.fail(refusal("This invitation has expired.", 410))),
      );
      s.expect(data("refused")).toHaveText("This invitation has expired.");
      s.expect(byRole("button", { name: "Accept" })).toBeAbsent();
    }),
  ),
);

// WHAT THE UPDATE MUST IGNORE

const commandsOf = (returned: { readonly commands?: ReadonlyArray<unknown> | undefined }) =>
  Option.getOrElse(Option.fromUndefinedOr(returned.commands), () => []);

/** The Members page of Acme, as an admin, with Mia and Owen listed. */
const listedModel = (workspace: typeof ACME_ADMIN = ACME_ADMIN) => {
  const start = init(Option.getOrThrow(urlFromString(`https://prddd.test${MEMBERS_PATH}`))).model;
  const signed = update(start, signedIn(meOf([PERSONAL, workspace]))).model;
  return update(signed, membersLoaded(ACME.id, Result.succeed(rosterOf([ADA, OWEN, MIA])))).model;
};

const IGNORED: ReadonlyArray<readonly [string, SettingsMessage]> = [
  [
    "a roster for another workspace",
    SettingsMessage.SettledLoadMembers({
      result: Result.succeed(rosterOf([])),
      workspace: "w_zzzzzzzzzzzz",
    }),
  ],
  [
    "an invitation nobody asked for",
    SettingsMessage.SettledInviteMember({
      result: Result.succeed(invitationOf("inv_bbbbbbbbbbbb", "x@example.com", "member")),
      workspace: ACME.id,
    }),
  ],
  [
    "a removal nobody asked for",
    SettingsMessage.SettledRemoveMember({
      result: Result.void,
      userId: MIA.userId,
      workspace: ACME.id,
    }),
  ],
  [
    "a role nobody asked for",
    SettingsMessage.SettledChangeMemberRole({
      result: Result.succeed(MIA_ADMIN),
      workspace: ACME.id,
    }),
  ],
  [
    "a revocation nobody asked for",
    SettingsMessage.SettledRevokeInvitation({
      id: "inv_bbbbbbbbbbbb",
      result: Result.void,
      workspace: ACME.id,
    }),
  ],
  ["a removal confirmed with none asked", SettingsMessage.ClickedConfirmRemove()],
  ["a removal cancelled with none asked", SettingsMessage.ClickedCancelRemove()],
  ["a note dismissed that is not there", SettingsMessage.ClickedDismissMembersNotice()],
  ["an invitation sent with no address", SettingsMessage.SubmittedInvite()],
  [
    "a role chosen on the person's own row",
    SettingsMessage.ChangedMemberRole({ role: "owner", userId: ADA.userId }),
  ],
  [
    "a role chosen on an owner's row by an admin",
    SettingsMessage.ChangedMemberRole({ role: "member", userId: OWEN.userId }),
  ],
  [
    "the role a member already has",
    SettingsMessage.ChangedMemberRole({ role: "member", userId: MIA.userId }),
  ],
  [
    "the owner role, which an admin cannot give",
    SettingsMessage.ChangedMemberRole({ role: "owner", userId: MIA.userId }),
  ],
  [
    "a removal of an owner by an admin",
    SettingsMessage.ClickedRemoveMember({ userId: OWEN.userId }),
  ],
  ["a removal of someone not listed", SettingsMessage.ClickedRemoveMember({ userId: "u_nobody" })],
  [
    "a revocation of an invitation not listed",
    SettingsMessage.ClickedRevokeInvitation({ id: "inv_cccccccccccc" }),
  ],
  ["an invitation accepted that was never offered", SettingsMessage.ClickedAcceptInvitation()],
  ["a new agent on the Members page", SettingsMessage.ClickedNewAgent()],
];

it.effect.each(IGNORED)("the update ignores %s", ([, fact]) =>
  inHostedBuild(
    Effect.sync(() => {
      const model = listedModel();
      const next = update(model, settingsMessage(fact));
      expect(next.model).toEqual(model);
      expect(commandsOf(next)).toEqual([]);
    }),
  ),
);

it.effect("a member's page ignores every way to change it", () =>
  inHostedBuild(
    Effect.sync(() => {
      const model = listedModel(ACME_MEMBER);
      Array.forEach(
        [
          SettingsMessage.ChangedInviteEmail({ email: "x@example.com" }),
          SettingsMessage.SubmittedInvite(),
          SettingsMessage.ClickedRemoveMember({ userId: MIA.userId }),
          SettingsMessage.ChangedMemberRole({ role: "admin", userId: MIA.userId }),
        ],
        (fact) => {
          const next = update(model, settingsMessage(fact));
          expect(next.model).toEqual(model);
          expect(commandsOf(next)).toEqual([]);
        },
      );
    }),
  ),
);

it.effect("while a request is out, another change starts nothing", () =>
  inHostedBuild(
    Effect.sync(() => {
      const asked = update(
        listedModel(),
        settingsMessage(SettingsMessage.ClickedRemoveMember({ userId: MIA.userId })),
      );
      const confirmed = update(
        asked.model,
        settingsMessage(SettingsMessage.ClickedConfirmRemove()),
      );
      expect(commandsOf(confirmed)).toHaveLength(1);
      Array.forEach(
        [
          SettingsMessage.ClickedRemoveMember({ userId: MIA.userId }),
          SettingsMessage.ChangedMemberRole({ role: "admin", userId: MIA.userId }),
          SettingsMessage.ClickedConfirmRemove(),
        ],
        (fact) => {
          const next = update(confirmed.model, settingsMessage(fact));
          expect(next.model).toEqual(confirmed.model);
          expect(commandsOf(next)).toEqual([]);
        },
      );
    }),
  ),
);

it.effect("a role chosen for one workspace's invitations does not carry over to another's", () =>
  inHostedBuild(
    Effect.sync(() => {
      const other = Struct.assign(ACME_ADMIN, { id: "w_cccccccccccc", name: "Other" });
      const start = init(
        Option.getOrThrow(urlFromString(`https://prddd.test${MEMBERS_PATH}`)),
      ).model;
      const signed = update(start, signedIn(meOf([PERSONAL, ACME_ADMIN, other]))).model;
      const listed = update(
        signed,
        membersLoaded(ACME.id, Result.succeed(rosterOf([ADA, MIA]))),
      ).model;
      const chosen = update(
        listed,
        settingsMessage(SettingsMessage.ChangedInviteRole({ role: "admin" })),
      ).model;
      expect(Option.getOrThrow(chosen.maybeHosted).settings.members.role).toBe("admin");
      const elsewhere = update(
        chosen,
        Message.ChangedUrl({
          url: { hash: "", pathname: `/settings/w/${other.id}/members`, search: "" },
        }),
      );
      expect(Option.getOrThrow(elsewhere.model.maybeHosted).settings.members.role).toBe("member");
    }),
  ),
);

it.effect("an invitation accepted after the person went elsewhere does not pull them back", () =>
  inHostedBuild(
    Effect.sync(() => {
      const start = init(
        Option.getOrThrow(urlFromString(`https://prddd.test${INVITE_PATH}`)),
      ).model;
      const signed = update(start, signedIn(meOf([PERSONAL]))).model;
      const offeredModel = update(signed, offered(Result.succeed(WORKSPACE_OFFER))).model;
      const accepting = update(
        offeredModel,
        settingsMessage(SettingsMessage.ClickedAcceptInvitation()),
      );
      expect(commandsOf(accepting)).toHaveLength(1);
      const left = update(
        accepting.model,
        Message.ChangedUrl({ url: { hash: "", pathname: "/shared", search: "" } }),
      );
      const late = update(
        left.model,
        settingsMessage(
          SettingsMessage.SettledAcceptInvitation({ result: Result.void, token: "tok_abc123" }),
        ),
      );
      // The answer comes in on a page that is not the invitation's: nothing leaves it.
      expect(late.model).toEqual(left.model);
      expect(commandsOf(late)).toEqual([]);
    }),
  ),
);
