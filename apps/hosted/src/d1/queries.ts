import {
  Access,
  Document,
  DocumentId,
  Role,
  User,
  UserId,
  Workspace,
  WorkspaceId,
} from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import { Effect, Schema, Struct } from "effect";
import { SqlSchema } from "effect/sql";

/**
 * Every read of D1 the Worker makes. A row decodes through a schema built from the contract's, so a
 * value outside its schema, such as a workspace of an unknown kind, fails the read with a
 * `SchemaError` instead of reaching the caller as a row. Better Auth's tables keep its camelCase
 * columns and prddd's are snake_case, as the numbered migrations make them.
 */

/** A workspace a person belongs to, from `member` joined to `workspaces`. */
export const MembershipRow = Schema.Struct({
  created_at: Workspace.fields.createdAt,
  id: Workspace.fields.id,
  kind: Workspace.fields.kind,
  name: Workspace.fields.name,
  role: Role,
  plan: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  grace_ends_at: Schema.NullOr(Schema.String),
  cancel_at_period_end: Schema.NullOr(Schema.Int),
  seats: Schema.NullOr(Schema.Int),
});

/** A document a person holds a grant on, with the name of the workspace it is in. */
export const GrantRow = Schema.Struct({
  access: Access,
  id: DocumentId,
  title: Document.fields.title,
  workspace_name: Workspace.fields.name,
});

/** The workspaces `user` is a member of, oldest first. */
export const membershipsOf = Effect.fn("membershipsOf")(function* (user: UserId) {
  const sql = yield* D1Client.D1Client;
  return yield* SqlSchema.findAll({
    Request: UserId,
    Result: MembershipRow,
    execute: (id) => sql`
      select w.id, w.kind, w.name, w.created_at, m.role,s.plan,s.status,s.grace_ends_at,s.cancel_at_period_end,s.seats
      from member m join workspaces w on w.organization_id = m.organizationId
      left join subscriptions s on s.workspace_id=w.id
      where m.userId = ${id}
      order by w.created_at, w.id`,
  })(user);
});

/** The documents `user` holds grants on in workspaces they are not a member of. */
export const grantsOf = Effect.fn("grantsOf")(function* (user: UserId) {
  const sql = yield* D1Client.D1Client;
  return yield* SqlSchema.findAll({
    Request: UserId,
    Result: GrantRow,
    execute: (id) => sql`
      select d.id, d.title, g.access, w.name as workspace_name
      from document_grants g
        join documents d on d.id = g.document_id
        join workspaces w on w.id = d.workspace_id
      where g.user_id = ${id}
        and not exists (
          select 1 from member m where m.organizationId = w.organization_id and m.userId = g.user_id
        )
      order by d.title, d.id`,
  })(user);
});

/** The ID of `owner`'s personal workspace, if they have one. */
export const personalWorkspaceOf = Effect.fn("personalWorkspaceOf")(function* (owner: UserId) {
  const sql = yield* D1Client.D1Client;
  return yield* SqlSchema.findOneOption({
    Request: UserId,
    Result: Schema.Struct({ id: WorkspaceId }),
    execute: (id) => sql`
      select w.id from workspaces w join member m on m.organizationId = w.organization_id
      where m.userId = ${id} and w.kind = 'personal' limit 1`,
  })(owner);
});

/** The users with this ID: none, or the one. */
export const usersWithId = Effect.fn("usersWithId")(function* (userId: string) {
  const sql = yield* D1Client.D1Client;
  return yield* SqlSchema.findAll({
    Request: Schema.String,
    Result: Schema.Struct(Struct.pick(User.fields, ["id", "name", "email"])),
    execute: (id) => sql`select id, name, email from user where id = ${id}`,
  })(userId);
});

/** The kinds of the workspaces of this organization: one, or none. */
export const kindsOfOrganization = Effect.fn("kindsOfOrganization")(function* (
  organizationId: string,
) {
  const sql = yield* D1Client.D1Client;
  return yield* SqlSchema.findAll({
    Request: Schema.String,
    Result: Schema.Struct({ kind: Workspace.fields.kind }),
    execute: (id) => sql`select kind from workspaces where organization_id = ${id}`,
  })(organizationId);
});
