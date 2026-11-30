import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Document, Invitation, MembersReply, MyWorkspace } from "@prddd/contract/hosted";
import { it, expect } from "@effect/vitest";
import { Array, Deferred, Effect, Option, Ref, Schema, String } from "effect";
import {
  address,
  answerOf,
  migrate,
  origin,
  outbox,
  post,
  send,
  signIn,
  web,
} from "./hosted-fixture.ts";

const token = Effect.gen(function* () {
  const sent = yield* Ref.get(outbox);
  const mail = yield* Effect.fromOption(Array.last(sent));
  const matches = yield* Effect.fromOption(String.match(/\/invite\/([a-zA-Z0-9_-]+)/u)(mail.text));
  return yield* Effect.fromOption(Array.get(matches, 1));
});
const remove = (path: string, cookie: string) =>
  Effect.promise(() =>
    web.handler(new Request(origin + path, { method: "DELETE", headers: { cookie, origin } })),
  );
const put = (path: string, body: unknown, cookie: string) =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(body).pipe(
    Effect.orDie,
    Effect.flatMap((text) =>
      Effect.promise(() =>
        web.handler(
          new Request(origin + path, {
            method: "PUT",
            headers: { cookie, origin, "content-type": "application/json" },
            body: text,
          }),
        ),
      ),
    ),
  );
it.effect(
  "a confirmed invitee joins only the intended workspace once; removal revokes their access",
  () =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        applyD1Migrations(
          env.DB,
          Array.filter(env.MIGRATIONS, (m) => !String.startsWith("0011_")(m.name)),
        ),
      );
      yield* migrate;
      const owner = yield* signIn(address("members-owner"));
      const email = address("members-colleague");
      const member = yield* signIn(email);
      const stranger = yield* signIn(address("members-stranger"));
      const team = yield* post("/api/workspaces", { name: "Test team" }, owner.cookie).pipe(
        Effect.flatMap(answerOf(MyWorkspace)),
        Effect.map((r) => r.body),
      );
      const base = "/api/workspaces/" + team.id;
      const invited = yield* post(
        base + "/invitations",
        { email, role: "member" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Invitation)));
      expect(invited.body.status).toBe("pending");
      const secret = yield* token;
      const route = "/api/invitations/" + secret + "/accept";
      const wrong = yield* post(route, {}, stranger.cookie);
      expect(wrong.status).toBe(403);
      const forbidden = yield* Effect.promise(() => wrong.text());
      expect(forbidden).not.toContain(email);
      const accepted = yield* post(route, {}, member.cookie);
      expect(accepted.ok).toBe(true);
      const twice = yield* post(route, {}, member.cookie);
      expect(twice.status).toBe(404);
      const roster = yield* send(base + "/members", { cookie: member.cookie }).pipe(
        Effect.flatMap(answerOf(MembersReply)),
      );
      expect(Array.map(roster.body.members, (m) => m.userId)).toContain(member.userId);
      expect(roster.body.invitations).toBeUndefined();
      const doc = yield* post(
        base + "/documents",
        { title: "Team only", clientId: "team" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Document)));
      const docpath = "/api/documents/" + doc.body.id;
      const before = yield* send(docpath, { cookie: member.cookie });
      expect(before.status).toBe(200);
      const last = yield* remove(base + "/members/" + owner.userId, owner.cookie);
      expect(last.status).toBe(403);
      const removed = yield* remove(base + "/members/" + member.userId, owner.cookie);
      expect(removed.ok).toBe(true);
      const after = yield* send(docpath, { cookie: member.cookie });
      expect(after.status).toBe(404);
      const guest = yield* post(
        docpath + "/invitations",
        { email, access: "comment" },
        owner.cookie,
      );
      expect(guest.ok).toBe(true);
      const guestToken = yield* token;
      const epoch = Effect.promise(() =>
        env.DB.prepare("select access_epoch from documents where id=?")
          .bind(doc.body.id)
          .first<number>("access_epoch"),
      );
      const beforeGrant = yield* epoch;
      const guestAccepted = yield* post(
        "/api/invitations/" + guestToken + "/accept",
        {},
        member.cookie,
      );
      expect(guestAccepted.ok).toBe(true);
      const afterGrant = yield* epoch;
      expect(afterGrant).toBe(Number(beforeGrant) + 1);
      const granted = yield* send(docpath, { cookie: member.cookie });
      expect(granted.ok).toBe(true);
      const hidden = yield* send(base + "/members", { cookie: member.cookie });
      expect(hidden.status).toBe(404);
      const expired = yield* post(
        base + "/invitations",
        { email: address("expired"), role: "admin" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Invitation)));
      const expiredToken = yield* token;
      yield* Effect.promise(() =>
        env.DB.prepare(
          "update workspace_invitations set expires_at='2000-01-01T00:00:00.000Z' where id=?",
        )
          .bind(expired.body.id)
          .run(),
      );
      const stale = yield* post("/api/invitations/" + expiredToken + "/accept", {}, member.cookie);
      expect(stale.status).toBe(404);
    }),
);

it.effect("concurrent self-demotions preserve a workspace owner", () =>
  Effect.gen(function* () {
    yield* migrate;
    const one = yield* signIn(address("first-owner"));
    const email = address("second-owner");
    const two = yield* signIn(email);
    const team = yield* post("/api/workspaces", { name: "Owner race" }, one.cookie).pipe(
      Effect.flatMap(answerOf(MyWorkspace)),
      Effect.map((r) => r.body),
    );
    const seeded = yield* post(
      "/api/workspaces/" + team.id + "/documents",
      { title: "Role epoch", clientId: "first" },
      one.cookie,
    );
    expect(seeded.status).toBe(201);
    const base = "/api/workspaces/" + team.id;
    const invited = yield* post(base + "/invitations", { email, role: "admin" }, one.cookie);
    expect(invited.ok).toBe(true);
    const secret = yield* token;
    const joined = yield* post("/api/invitations/" + secret + "/accept", {}, two.cookie);
    expect(joined.ok).toBe(true);
    const change = (id: string, role: string, cookie: string) =>
      Schema.encodeEffect(Schema.fromJsonString(Schema.Struct({ role: Schema.String })))({
        role,
      }).pipe(
        Effect.flatMap((body) =>
          Effect.promise(() =>
            web.handler(
              new Request(origin + base + "/members/" + id, {
                method: "PATCH",
                headers: { cookie, origin, "content-type": "application/json" },
                body,
              }),
            ),
          ),
        ),
      );
    const promote = yield* change(two.userId, "owner", one.cookie);
    expect(promote.ok).toBe(true);
    const results = yield* Effect.all(
      [change(one.userId, "member", one.cookie), change(two.userId, "member", two.cookie)],
      { concurrency: 2 },
    );
    expect(Array.filter(results, (r) => r.ok)).toHaveLength(1);
    const n = yield* Effect.promise(() =>
      env.DB.prepare(
        "select count(*) as n from member m join workspaces w on w.organization_id=m.organizationId where w.id=? and m.role='owner'",
      )
        .bind(team.id)
        .first<number>("n"),
    );
    expect(n).toBe(1);
  }),
);

it.effect("joining the workspace ends the person's pending guest invitations there", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("joining-owner"));
    const email = address("joining-guest");
    const person = yield* signIn(email);
    const team = yield* post("/api/workspaces", { name: "Joining" }, owner.cookie).pipe(
      Effect.flatMap(answerOf(MyWorkspace)),
      Effect.map((r) => r.body),
    );
    const base = "/api/workspaces/" + team.id;
    const doc = yield* post(
      base + "/documents",
      { title: "Joining", clientId: "joining" },
      owner.cookie,
    ).pipe(Effect.flatMap(answerOf(Document)));
    const asGuest = yield* post(
      "/api/documents/" + doc.body.id + "/invitations",
      { email, access: "comment" },
      owner.cookie,
    );
    expect(asGuest.ok).toBe(true);
    const guestToken = yield* token;
    const asMember = yield* post(base + "/invitations", { email, role: "member" }, owner.cookie);
    expect(asMember.ok).toBe(true);
    const joined = yield* post("/api/invitations/" + (yield* token) + "/accept", {}, person.cookie);
    expect(joined.ok).toBe(true);
    const pendingGuests = yield* Effect.promise(() =>
      env.DB.prepare(
        "select count(*) as n from document_invitations where document_id=? and status='pending'",
      )
        .bind(doc.body.id)
        .first<number>("n"),
    );
    expect(pendingGuests).toBe(0);
    const stale = yield* post("/api/invitations/" + guestToken + "/accept", {}, person.cookie);
    expect(stale.status).toBe(404);
  }),
);

// A team whose admin invited a second address of their own, to the workspace and to one document.
const issuedByAdmin = Effect.fn("issuedByAdmin")(function* (name: string) {
  const owner = yield* signIn(address(name + "-owner"));
  const team = yield* post("/api/workspaces", { name }, owner.cookie).pipe(
    Effect.flatMap(answerOf(MyWorkspace)),
    Effect.map((r) => r.body),
  );
  const base = "/api/workspaces/" + team.id;
  const doc = yield* post(base + "/documents", { title: name, clientId: name }, owner.cookie).pipe(
    Effect.flatMap(answerOf(Document)),
  );
  const adminEmail = address(name + "-admin");
  const admin = yield* signIn(adminEmail);
  const invited = yield* post(
    base + "/invitations",
    { email: adminEmail, role: "admin" },
    owner.cookie,
  );
  expect(invited.ok).toBe(true);
  const joined = yield* post("/api/invitations/" + (yield* token) + "/accept", {}, admin.cookie);
  expect(joined.ok).toBe(true);
  const aliasEmail = address(name + "-alias");
  const alias = yield* signIn(aliasEmail);
  const toTeam = yield* post(
    base + "/invitations",
    { email: aliasEmail, role: "admin" },
    admin.cookie,
  );
  expect(toTeam.ok).toBe(true);
  const workspaceToken = yield* token;
  const toDocument = yield* post(
    "/api/documents/" + doc.body.id + "/invitations",
    { email: aliasEmail, access: "comment" },
    admin.cookie,
  );
  expect(toDocument.ok).toBe(true);
  const documentToken = yield* token;
  const accept = (secret: string) =>
    Effect.map(post("/api/invitations/" + secret + "/accept", {}, alias.cookie), (r) => r.status);
  return {
    owner,
    admin,
    base,
    workspace: team.id,
    document: doc.body.id,
    aliasEmail,
    workspaceToken,
    documentToken,
    accept,
  };
});

it.effect("a removed admin's pending invitations no longer admit anyone", () =>
  Effect.gen(function* () {
    yield* migrate;
    const team = yield* issuedByAdmin("removed-issuer");
    const removed = yield* remove(team.base + "/members/" + team.admin.userId, team.owner.cookie);
    expect(removed.ok).toBe(true);
    const toWorkspace = yield* team.accept(team.workspaceToken);
    const toDocument = yield* team.accept(team.documentToken);
    expect([toWorkspace, toDocument]).toEqual([404, 404]);
  }),
);

it.effect("a demoted admin's pending invitations no longer admit anyone or hold a seat", () =>
  Effect.gen(function* () {
    yield* migrate;
    const team = yield* issuedByAdmin("demoted-issuer");
    const seats = Effect.promise(() =>
      env.DB.prepare("select members from usage where workspace_id=?")
        .bind(team.workspace)
        .first<number>("members"),
    );
    const before = yield* seats;
    const demoted = yield* Schema.encodeEffect(
      Schema.fromJsonString(Schema.Struct({ role: Schema.String })),
    )({ role: "member" }).pipe(
      Effect.flatMap((body) =>
        Effect.promise(() =>
          web.handler(
            new Request(origin + team.base + "/members/" + team.admin.userId, {
              method: "PATCH",
              headers: { cookie: team.owner.cookie, origin, "content-type": "application/json" },
              body,
            }),
          ),
        ),
      ),
    );
    expect(demoted.ok).toBe(true);
    const after = yield* seats;
    expect([before, after]).toEqual([3, 2]);
    const toWorkspace = yield* team.accept(team.workspaceToken);
    const toDocument = yield* team.accept(team.documentToken);
    expect([toWorkspace, toDocument]).toEqual([404, 404]);
    const again = yield* post(
      team.base + "/invitations",
      { email: team.aliasEmail, role: "member" },
      team.owner.cookie,
    );
    expect(again.status).toBe(200);
    const pendingGuests = yield* Effect.promise(() =>
      env.DB.prepare(
        "select count(*) as n from document_invitations where document_id=? and status='pending'",
      )
        .bind(team.document)
        .first<number>("n"),
    );
    expect(pendingGuests).toBe(0);
    const guestAgain = yield* post(
      "/api/documents/" + team.document + "/invitations",
      { email: address("demoted-issuer-guest"), access: "comment" },
      team.owner.cookie,
    );
    expect(guestAgain.status).toBe(200);
  }),
);

it.effect("a guest's grant stays at comment or below and removing it closes their socket", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("grant-owner"));
    const email = address("grant-guest");
    const guest = yield* signIn(email);
    const doc = yield* post(
      "/api/workspaces/" + owner.workspaceId + "/documents",
      { title: "Shared", clientId: "shared" },
      owner.cookie,
    ).pipe(Effect.flatMap(answerOf(Document)));
    const docpath = "/api/documents/" + doc.body.id;
    const invited = yield* post(
      docpath + "/invitations",
      { email, access: "comment" },
      owner.cookie,
    );
    expect(invited.ok).toBe(true);
    const secret = yield* token;
    const accepted = yield* post("/api/invitations/" + secret + "/accept", {}, guest.cookie);
    expect(accepted.ok).toBe(true);
    const grant = docpath + "/grants/" + guest.userId;
    const raised = yield* put(grant, { access: "edit" }, owner.cookie);
    expect(raised.status).toBe(400);
    const lowered = yield* put(grant, { access: "read" }, owner.cookie);
    expect(lowered.status).toBe(204);
    const narrowed = yield* put(docpath + "/member-access", { memberAccess: "read" }, owner.cookie);
    expect(narrowed.status).toBe(204);
    const live = yield* send(docpath + "/live", { cookie: guest.cookie, upgrade: "websocket" });
    expect(live.status).toBe(101);
    const socket = yield* Effect.fromOption(Option.fromNullOr(live.webSocket));
    const closed = yield* Deferred.make<number>();
    socket.addEventListener("close", ({ code }) => {
      Deferred.doneUnsafe(closed, Effect.succeed(code));
    });
    socket.accept();
    const removed = yield* remove(grant, owner.cookie);
    expect(removed.ok).toBe(true);
    const code = yield* Deferred.await(closed).pipe(Effect.timeout("5 seconds"));
    expect(code).toBe(4403);
    const after = yield* send(docpath, { cookie: guest.cookie });
    expect(after.status).toBe(404);
  }),
);
