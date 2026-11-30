import { D1Client } from "@effect/sql-d1";
import {
  Access,
  AccessPerson,
  Forbidden,
  StaleAuthorization,
  HostedApi,
  Invitation,
  Member,
  Role,
  atLeast,
  type DocumentId,
  type UserId,
  type WorkspaceId,
  type MemberAccess,
} from "@prddd/contract/hosted";
import { Array, Context, DateTime, Effect, Option, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AccountSettings } from "../auth.ts";
import { HostedEnv } from "../env.ts";
import { authorize, authorizeRead } from "../facts.ts";
import {
  accept,
  documentManager,
  invalid,
  invite,
  managerExists,
  membership,
  missing,
  offer,
} from "../invitations.ts";
import { Mailer } from "../mailer.ts";
import { PlanSettings } from "../plans.ts";
import { Principals } from "../principal.ts";
import { revoke, deliverRevocations } from "../revocation.ts";

const memberProjection = `select u.email,u.name,m.role,u.id as userId,w.id as workspaceId,
  case when typeof(m.createdAt)='integer' then strftime('%Y-%m-%dT%H:%M:%fZ',m.createdAt/1000,'unixepoch') else m.createdAt end as joinedAt
  from member m join workspaces w on w.organization_id=m.organizationId join user u on u.id=m.userId where w.id=?`;
const members = Effect.fn("workspaceMembers")(function* (workspace: WorkspaceId) {
  const { facts, principal } = yield* membership(workspace);
  yield* authorizeRead(facts, { _tag: "workspace.read" });
  const { DB } = yield* HostedEnv;
  // Read the roster, invitations and caller's current role in one D1 snapshot.
  const now = yield* Effect.map(DateTime.now, DateTime.formatIso);
  const [roster, pending, roles] = yield* Effect.promise(() =>
    DB.batch([
      DB.prepare(memberProjection + " order by lower(u.name),u.id").bind(workspace),
      DB.prepare(
        "select * from hosted_invitations where workspaceId=? and kind='workspace' and status='pending' and expiresAt>? order by email,id",
      ).bind(workspace, now),
      DB.prepare(
        "select m.role from member m join workspaces w on w.organization_id=m.organizationId where w.id=? and m.userId=?",
      ).bind(workspace, principal.userId),
    ]),
  );
  const rolesNow = yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ role: Role })))(
    roles?.results,
  ).pipe(Effect.orDie);
  const caller = yield* Effect.fromOption(Array.head(rolesNow)).pipe(Effect.mapError(missing));
  const all = yield* Schema.decodeUnknownEffect(Schema.Array(Member))(roster?.results).pipe(
    Effect.orDie,
  );
  if (caller.role === "member") return { members: all };
  const invitations = yield* Schema.decodeUnknownEffect(Schema.Array(Invitation))(
    pending?.results,
  ).pipe(Effect.orDie);
  return { members: all, invitations };
});
const change = Effect.fn("changeWorkspaceMember")(function* (
  workspace: WorkspaceId,
  user: UserId,
  to: typeof Role.Type | null,
) {
  const { DB } = yield* HostedEnv;
  const { facts, principal } = yield* membership(workspace);
  yield* authorizeRead(facts, { _tag: "workspace.read" });
  const before = yield* Effect.promise(() =>
    DB.prepare(memberProjection + " and u.id=?")
      .bind(workspace, user)
      .first(),
  );
  if (before === null) return yield* missing();
  const member = yield* Schema.decodeUnknownEffect(Member)(before).pipe(Effect.orDie);
  yield* authorize(facts, { _tag: "workspace.manageMembers", from: member.role, to });
  if (to === null) {
    yield* revoke({ kind: "member", workspace, user }, principal.userId).pipe(
      Effect.catch((e) => (Schema.is(Forbidden)(e) ? Effect.fail(e) : Effect.die(e))),
    );
    return member;
  }
  const [changed] = yield* Effect.promise(() =>
    DB.batch([
      DB.prepare(`update member set role=? where organizationId=(select organization_id from workspaces where id=?) and userId=? and role=? and ${managerExists}
 and ((role!='owner' and ?!='owner') or exists(select 1 from member actor where actor.organizationId=member.organizationId and actor.userId=? and actor.role='owner'))
 and (role!='owner' or ?='owner' or exists(select 1 from member other where other.organizationId=member.organizationId and other.userId!=member.userId and other.role='owner')) returning userId`).bind(
        to,
        workspace,
        user,
        member.role,
        workspace,
        principal.userId,
        to,
        principal.userId,
        to,
      ),
      // Invitations the person sent carry authority a member no longer has. Revoking them, once the
      // role above is in place, frees each one's seat through release_invitation_seat.
      DB.prepare(
        "update workspace_invitations set status='revoked' where workspace_id=? and invited_by=? and status='pending' and exists(select 1 from member m join workspaces w on w.organization_id=m.organizationId where w.id=? and m.userId=? and m.role not in ('owner','admin'))",
      ).bind(workspace, user, workspace, user),
      // So are their guest invitations to a document they no longer manage, which would otherwise
      // keep the address from a new invitation and hold a guest place until they expire.
      DB.prepare(
        "update document_invitations set status='revoked' where workspace_id=? and invited_by=? and status='pending' and exists(select 1 from member m join workspaces w on w.organization_id=m.organizationId where w.id=? and m.userId=? and m.role not in ('owner','admin')) and not exists(select 1 from document_grants g where g.document_id=document_invitations.document_id and g.user_id=document_invitations.invited_by and g.access='manage')",
      ).bind(workspace, user, workspace, user),
    ]),
  );
  if (changed === undefined || Array.isReadonlyArrayEmpty(changed.results))
    return yield* new Forbidden({
      message: "The last owner cannot be demoted and only an owner may change an owner.",
    });
  yield* deliverRevocations(Option.none(), { workspace }).pipe(Effect.orDie);
  return { ...member, role: to };
});
const cancel = Effect.fn("cancelWorkspaceInvitation")(function* (
  workspace: WorkspaceId,
  id: string,
) {
  const { facts, principal } = yield* membership(workspace);
  yield* authorize(facts, { _tag: "workspace.manageMembers", from: null, to: null });
  const { DB } = yield* HostedEnv;
  const result = yield* Effect.promise(() =>
    DB.prepare(
      "update workspace_invitations set status='revoked' where id=? and workspace_id=? and status='pending' and " +
        managerExists,
    )
      .bind(id, workspace, workspace, principal.userId)
      .run(),
  );
  return yield* result.meta.changes === 0 ? Effect.fail(missing()) : Effect.void;
});
const getAccess = Effect.fn("documentRoster")(function* (id: DocumentId) {
  const { document, epoch } = yield* documentManager(id, true);
  const { DB } = yield* HostedEnv;
  const now = yield* Effect.map(DateTime.now, DateTime.formatIso);
  const rows = yield* Effect.promise(() =>
    DB.prepare(
      `select u.name,u.email,u.id as userId,m.role,g.access as extra from (select m.userId as id from member m join workspaces w on w.organization_id=m.organizationId where w.id=? union select user_id from document_grants where document_id=?) scoped join user u on u.id=scoped.id left join workspaces w on w.id=? left join member m on m.userId=u.id and m.organizationId=w.organization_id left join document_grants g on g.user_id=u.id and g.document_id=? order by lower(u.name),u.id`,
    )
      .bind(document.workspaceId, id, document.workspaceId, id)
      .all<{
        name: string;
        email: string;
        userId: UserId;
        role: typeof Role.Type | null;
        extra: Access | null;
      }>(),
  );
  const people = Array.map(rows.results, (row): typeof AccessPerson.Type => {
    const elevated = row.role === "owner" || row.role === "admin";
    const guest = row.role === null;
    const byGrant =
      row.extra !== null &&
      (guest || document.memberAccess === "none" || atLeast(row.extra, document.memberAccess));
    const granted =
      guest && row.extra !== null && atLeast(row.extra, "edit") ? "comment" : row.extra;
    return {
      name: row.name,
      email: row.email,
      userId: row.userId,
      kind: guest ? "guest" : "member",
      access: elevated ? "manage" : byGrant && granted !== null ? granted : document.memberAccess,
      reason:
        row.role === "owner"
          ? "owner"
          : row.role === "admin"
            ? "admin"
            : byGrant
              ? "invited"
              : "member-access",
    };
  });
  const pending = yield* Effect.promise(() =>
    DB.prepare(
      "select * from hosted_invitations where documentId=? and status='pending' and expiresAt>? order by email,id",
    )
      .bind(id, now)
      .all(),
  );
  const invitations = yield* Schema.decodeUnknownEffect(Schema.Array(Invitation))(
    pending.results,
  ).pipe(Effect.orDie);
  const checked = yield* documentManager(id, true);
  if (checked.epoch !== epoch) return yield* missing();
  return {
    people,
    invitations,
    memberAccess: document.memberAccess,
    visibility: document.visibility,
  };
});
const set = Effect.fn("setDocumentGrant")(function* (
  id: DocumentId,
  user: UserId,
  level: Access | null,
) {
  const { document, epoch, principal } = yield* documentManager(id);
  if (level === null)
    return yield* revoke({ kind: "grant", document: id, user }, principal.userId, epoch).pipe(
      Effect.catch((e) =>
        Schema.is(Schema.Union([Forbidden, StaleAuthorization]))(e)
          ? Effect.fail(e)
          : Effect.die(e),
      ),
    );
  const { DB } = yield* HostedEnv;
  const at = yield* Effect.map(DateTime.now, DateTime.formatIso);
  const result = yield* Effect.promise(() =>
    DB.prepare(
      `insert into document_grants(document_id,user_id,access,granted_by,at) select ?,?,?,?,? where exists(select 1 from documents where id=? and access_epoch=?) and exists(select 1 from user where id=?) and (exists(select 1 from member m join workspaces w on w.organization_id=m.organizationId where w.id=? and m.userId=?) or (? in ('comment','read') and exists(select 1 from document_grants where document_id=? and user_id=?))) on conflict(document_id,user_id) do update set access=excluded.access,granted_by=excluded.granted_by,at=excluded.at`,
    )
      .bind(
        id,
        user,
        level,
        principal.userId,
        at,
        id,
        epoch,
        user,
        document.workspaceId,
        user,
        level,
        id,
        user,
      )
      .run(),
  );
  if (result.meta.changes === 0)
    return yield* invalid(
      "access",
      "Invite a guest before changing their grant. Guests may read or comment.",
    );
  return yield* deliverRevocations(Option.none(), { document: id }).pipe(Effect.orDie);
});
const setMember = Effect.fn("setMemberAccess")(function* (id: DocumentId, access: MemberAccess) {
  const { epoch } = yield* documentManager(id);
  const { DB } = yield* HostedEnv;
  const result = yield* Effect.promise(() =>
    DB.prepare("update documents set member_access=? where id=? and access_epoch=?")
      .bind(access, id, epoch)
      .run(),
  );
  if (result.meta.changes === 0) return yield* missing();
  return yield* deliverRevocations(Option.none(), { document: id }).pipe(Effect.orDie);
});
export const MembersLive = HttpApiBuilder.group(HostedApi, "members", (handlers) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<
      D1Client.D1Client | HostedEnv | Principals | Mailer | AccountSettings | PlanSettings
    >();
    const run = Effect.provideContext(
      Context.pick(
        D1Client.D1Client,
        HostedEnv,
        Principals,
        Mailer,
        AccountSettings,
        PlanSettings,
      )(context),
    );
    return handlers
      .handle("listMembers", ({ params }) => members(params.id).pipe(run))
      .handle("inviteMember", ({ params, payload }) =>
        invite({ kind: "workspace", workspace: params.id, role: payload.role }, payload.email).pipe(
          run,
        ),
      )
      .handle("changeRole", ({ params, payload }) =>
        change(params.id, params.user, payload.role).pipe(run),
      )
      .handle("removeMember", ({ params }) =>
        change(params.id, params.user, null).pipe(Effect.asVoid, run),
      )
      .handle("cancelInvite", ({ params }) => cancel(params.id, params.inv).pipe(run))
      .handle("getAccess", ({ params }) => getAccess(params.id).pipe(run))
      .handle("setGrant", ({ params, payload }) =>
        set(params.id, params.user, payload.access).pipe(run),
      )
      .handle("removeGrant", ({ params }) => set(params.id, params.user, null).pipe(run))
      .handle("setMemberAccess", ({ params, payload }) =>
        setMember(params.id, payload.memberAccess).pipe(run),
      )
      .handle("inviteGuest", ({ params, payload }) =>
        invite({ kind: "document", id: params.id, access: payload.access }, payload.email).pipe(
          run,
        ),
      )
      .handle("offer", ({ params }) => offer(params.token).pipe(run))
      .handle("acceptInvite", ({ params }) => accept(params.token).pipe(run));
  }),
);
