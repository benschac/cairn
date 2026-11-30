import { deliverRevocations } from "./revocation.ts";
import {
  Forbidden,
  InvalidInput,
  Invitation,
  InvitationOffer,
  LimitReached,
  NotFound,
  Unauthenticated,
  newId,
  randomId,
  type DocumentId,
  type UserId,
  type WorkspaceId,
  type InviteRole,
  type GuestAccess,
} from "@prddd/contract/hosted";
import { DateTime, Effect, Option, Schema, String } from "effect";
import { Base64Url, Hex } from "effect/encoding";
import { AccountSettings } from "./auth.ts";
import { HostedEnv } from "./env.ts";
import { Mailer } from "./mailer.ts";
import { currentPrincipal } from "./principal.ts";
import { planOfWorkspace } from "./plans.ts";
import { limitReached } from "./entitlements.ts";
import { authorizeRead, authorize, loadFacts } from "./facts.ts";

export const missing = () => new NotFound({ message: "Not found." });
export const invalid = (field: string, message: string) => new InvalidInput({ field, message });
export const person = Effect.gen(function* () {
  const principal = yield* currentPrincipal;
  if (principal.kind === "anonymous")
    return yield* new Unauthenticated({ message: "Sign in to continue." });
  if (principal.kind !== "user")
    return yield* new Forbidden({ message: "Only a person can manage invitations." });
  return principal;
});
export const membership = Effect.fn("membershipFacts")(function* (workspace: WorkspaceId) {
  const principal = yield* person;
  const { facts } = yield* loadFacts(principal, { document: null, workspace, thread: null });
  return { principal, facts };
});
export const documentManager = Effect.fn("documentManager")(function* (
  id: DocumentId,
  read: boolean = false,
) {
  const principal = yield* person;
  const { facts, accessEpoch } = yield* loadFacts(principal, {
    document: id,
    workspace: null,
    thread: null,
  });
  yield* (read ? authorizeRead : authorize)(facts, { _tag: "document.manage" });
  if (facts.document === null || Option.isNone(accessEpoch)) return yield* missing();
  return { principal, document: facts.document, epoch: accessEpoch.value };
});
const hashToken = (token: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).pipe(
    Effect.map((v) => Hex.encode(new Uint8Array(v))),
  );
export const expireInvitations = Effect.gen(function* () {
  const { DB } = yield* HostedEnv;
  const now = yield* Effect.map(DateTime.now, DateTime.formatIso);
  yield* Effect.promise(() =>
    DB.batch([
      DB.prepare(
        "update workspace_invitations set status='expired' where status='pending' and expires_at<=?",
      ).bind(now),
      DB.prepare(
        "update document_invitations set status='expired' where status='pending' and expires_at<=?",
      ).bind(now),
    ]),
  );
});
type Scope =
  | { kind: "workspace"; workspace: WorkspaceId; role: typeof InviteRole.Type }
  | { kind: "document"; id: DocumentId; access: typeof GuestAccess.Type };
export const managerExists =
  "exists(select 1 from member m join workspaces w on w.organization_id=m.organizationId where w.id=? and m.userId=? and m.role in ('owner','admin') and w.kind='team')";
export const memberExists =
  "exists(select 1 from member m join workspaces w on w.organization_id=m.organizationId join user u on u.id=m.userId where w.id=? and lower(u.email)=lower(?))";
const guests = `(select count(*) from document_invitations where document_id=? and status='pending')+(select count(*) from document_grants g join documents d on d.id=g.document_id join workspaces w on w.id=d.workspace_id where g.document_id=? and not exists(select 1 from member m where m.organizationId=w.organization_id and m.userId=g.user_id))`;
export const invite = Effect.fn("invite")(function* (scope: Scope, email: string) {
  const signer = yield* person;
  const manager = scope.kind === "document" ? yield* documentManager(scope.id) : null;
  const workspace = scope.kind === "workspace" ? scope.workspace : manager?.document.workspaceId;
  if (workspace === undefined) return yield* missing();
  if (scope.kind === "workspace") {
    const { facts } = yield* membership(workspace);
    yield* authorize(facts, { _tag: "workspace.manageMembers", from: null, to: scope.role });
  }
  const { DB } = yield* HostedEnv;
  const at = yield* Effect.map(DateTime.now, DateTime.formatIso);
  yield* Effect.promise(() =>
    scope.kind === "workspace"
      ? DB.prepare(
          "update workspace_invitations set status='expired' where workspace_id=? and status='pending' and expires_at<=?",
        )
          .bind(workspace, at)
          .run()
      : DB.prepare(
          "update document_invitations set status='expired' where document_id=? and status='pending' and expires_at<=?",
        )
          .bind(scope.id, at)
          .run(),
  );
  const existing = yield* Effect.promise(() =>
    DB.prepare("select 1 as found where " + memberExists)
      .bind(workspace, email)
      .first<number>("found"),
  );
  if (existing !== null)
    return yield* invalid("email", "Already a member. Set their access in Share.");
  const normalized = String.toLowerCase(String.trim(email));
  const { limits, plan, billing } = yield* planOfWorkspace(workspace);
  const { origin } = yield* AccountSettings;
  const now = yield* DateTime.now;
  const expiresAt = DateTime.formatIso(DateTime.add(now, { days: 7 }));
  const token = yield* Effect.sync(() =>
    Base64Url.encode(crypto.getRandomValues(new Uint8Array(32))),
  );
  const digest = yield* hashToken(token);
  const id = yield* newId.invitation;
  const reservation =
    scope.kind === "workspace"
      ? DB.prepare(
          `insert or ignore into workspace_invitations(id,workspace_id,email,role,invited_by,token_hash,expires_at,status) select ?,?,?,?,?,?,?,'pending' where ${managerExists} and not ${memberExists} and exists(select 1 from usage where workspace_id=? and (? is null or members<?))`,
        ).bind(
          id,
          workspace,
          normalized,
          scope.role,
          signer.userId,
          digest,
          expiresAt,
          workspace,
          signer.userId,
          workspace,
          normalized,
          workspace,
          limits.members,
          limits.members,
        )
      : DB.prepare(
          `insert or ignore into document_invitations(id,workspace_id,document_id,email,access,invited_by,token_hash,expires_at,status) select ?,?,?,?,?,?,?,?,'pending' where exists(select 1 from documents where id=? and access_epoch=?) and not ${memberExists} and (? is null or ${guests}<?) and not exists(select 1 from document_grants g join user u on u.id=g.user_id where g.document_id=? and lower(u.email)=?)`,
        ).bind(
          id,
          workspace,
          scope.id,
          normalized,
          scope.access,
          signer.userId,
          digest,
          expiresAt,
          scope.id,
          manager?.epoch ?? -1,
          workspace,
          normalized,
          limits.guestsPerPrd,
          scope.id,
          scope.id,
          limits.guestsPerPrd,
          scope.id,
          normalized,
        );
  const inserted = yield* Effect.promise(() => reservation.run());
  if (inserted.meta.changes === 0) {
    if (scope.kind === "workspace" && limits.members !== null) {
      const members = yield* Effect.promise(() =>
        DB.prepare("select members from usage where workspace_id=?")
          .bind(workspace)
          .first<number>("members"),
      );
      if (members !== null && members >= limits.members)
        return yield* yield* limitReached(workspace, "members", members, limits.members);
    }
    if (scope.kind === "document" && limits.guestsPerPrd !== null) {
      const count = yield* Effect.promise(() =>
        DB.prepare("select " + guests + " as n")
          .bind(scope.id, scope.id)
          .first<number>("n"),
      );
      if (count !== null && count >= limits.guestsPerPrd)
        return yield* new LimitReached({
          dimension: "guests",
          allowed: limits.guestsPerPrd,
          used: count,
          plan,
          upgradeUrl:
            billing === "managed" ? origin + "/settings/w/" + workspace + "/billing" : null,
          message: "The guest allowance for this document is full.",
        });
    }
    return yield* invalid("email", "This invitation can no longer be created.");
  }
  const mailer = yield* Mailer;
  const url = origin + "/invite/" + token;
  yield* mailer
    .send({
      to: normalized,
      subject: "Invitation to Cairn",
      text: "Accept your invitation: " + url,
      html: '<a href="' + url + '">Accept your invitation</a>',
    })
    .pipe(
      Effect.tapError(() =>
        Effect.promise(() =>
          DB.prepare(
            "update " +
              (scope.kind === "workspace" ? "workspace_invitations" : "document_invitations") +
              " set status='revoked' where id=? and status='pending'",
          )
            .bind(id)
            .run(),
        ),
      ),
      Effect.orDie,
    );
  const result = yield* Effect.promise(() =>
    DB.prepare("select * from hosted_invitations where id=?").bind(id).first(),
  );
  return yield* Schema.decodeUnknownEffect(Invitation)(result).pipe(Effect.orDie);
});
const lookup = Effect.fn("invitationLookup")(function* (token: string) {
  const signer = yield* person;
  const { DB } = yield* HostedEnv;
  const at = yield* Effect.map(DateTime.now, DateTime.formatIso);
  const digest = yield* hashToken(token);
  const invitation = yield* Effect.promise(() =>
    DB.prepare(
      "select i.*,w.name as workspaceName,d.title as documentTitle from hosted_invitations i join workspaces w on w.id=i.workspaceId left join documents d on d.id=i.documentId where i.tokenHash=? and i.status='pending' and i.expiresAt>?",
    )
      .bind(digest, at)
      .first(),
  );
  if (invitation === null) return yield* missing();
  const record = yield* Schema.decodeUnknownEffect(Invitation)(invitation).pipe(Effect.orDie);
  const confirmed = yield* Effect.promise(() =>
    DB.prepare("select 1 as ok from user where id=? and emailVerified=1 and lower(email)=lower(?)")
      .bind(signer.userId, record.email)
      .first<number>("ok"),
  );
  if (confirmed === null)
    return yield* new Forbidden({ message: "This invitation was sent to another address." });
  return {
    record,
    offer: yield* Schema.decodeUnknownEffect(InvitationOffer)(invitation).pipe(Effect.orDie),
    signer,
  };
});
export const offer = Effect.fn("invitationOffer")(function* (token: string) {
  return (yield* lookup(token)).offer;
});
/**
 * The access epoch of the document a guest invitation names, while its inviter may still manage
 * that document under the policy the invite route applies. Otherwise the invitation admits no one.
 */
const issuerEpoch = Effect.fn("invitationIssuerEpoch")(function* (
  invitedBy: UserId,
  document: DocumentId,
) {
  const { facts, accessEpoch } = yield* loadFacts(
    { kind: "user", userId: invitedBy },
    { document, workspace: null, thread: null },
  );
  yield* authorize(facts, { _tag: "document.manage" }).pipe(Effect.mapError(() => missing()));
  return yield* Effect.fromOption(accessEpoch).pipe(Effect.mapError(() => missing()));
});
export const accept = Effect.fn("acceptInvitation")(function* (token: string) {
  const { record, signer } = yield* lookup(token);
  // The grant is written only if the document's access has not changed since this check.
  const epoch =
    record.kind === "document" ? yield* issuerEpoch(record.invitedBy, record.documentId) : -1;
  const { DB } = yield* HostedEnv;
  const now = yield* DateTime.now;
  const at = DateTime.formatIso(now);
  const table = record.kind === "workspace" ? "workspace_invitations" : "document_invitations";
  const valid =
    "status='pending' and expires_at>? and exists(select 1 from user where id=? and emailVerified=1 and lower(user.email)=lower(" +
    table +
    ".email))";
  const rows = yield* Effect.promise(() =>
    DB.batch([
      record.kind === "workspace"
        ? DB.prepare(
            `insert into member(id,organizationId,userId,role,createdAt) select ?,w.organization_id,?,i.role,? from workspace_invitations i join workspaces w on w.id=i.workspace_id where i.id=? and i.status='pending' and i.expires_at>? and exists(select 1 from user where id=? and emailVerified=1 and lower(email)=lower(i.email)) and not exists(select 1 from member where organizationId=w.organization_id and userId=?) and exists(select 1 from member inviter where inviter.organizationId=w.organization_id and inviter.userId=i.invited_by and inviter.role in ('owner','admin'))`,
          ).bind(randomId("mem"), signer.userId, at, record.id, at, signer.userId, signer.userId)
        : DB.prepare(
            `insert into document_grants(document_id,user_id,access,granted_by,at) select document_id,?,access,invited_by,? from document_invitations where id=? and ${valid} and not ${memberExists} and exists(select 1 from documents d where d.id=document_invitations.document_id and d.access_epoch=?) on conflict(document_id,user_id) do nothing`,
          ).bind(
            signer.userId,
            at,
            record.id,
            at,
            signer.userId,
            record.workspaceId,
            record.email,
            epoch,
          ),
      DB.prepare(
        "update " +
          table +
          " set status='accepted',accepted_by=? where id=? and changes()=1 and " +
          valid,
      ).bind(signer.userId, record.id, at, signer.userId),
      // A member is no guest: their pending guest invitations in the workspace end once they join,
      // so they stop counting toward a document's guests and holding their address.
      DB.prepare(
        `update document_invitations set status='revoked' where workspace_id=? and status='pending' and lower(email)=lower(?) and ${memberExists}`,
      ).bind(record.workspaceId, record.email, record.workspaceId, record.email),
    ]),
  );
  if (rows[1]?.meta.changes !== 1) return yield* missing();
  return yield* deliverRevocations(
    Option.none(),
    record.kind === "document"
      ? { document: record.documentId }
      : { workspace: record.workspaceId },
  ).pipe(Effect.orDie);
});
