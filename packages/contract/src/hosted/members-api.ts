import { Schema } from "effect";
import { Access, Invitation, MemberAccess } from "./access.ts";
import { Member } from "./workspace.ts";
import { DocumentId, UserId, WorkspaceId } from "./ids.ts";

export const InviteRole = Schema.Literals(["member", "admin"]);
export const GuestAccess = Schema.Literals(["read", "comment"]);
export const MembersReply = Schema.Struct({
  members: Schema.Array(Member),
  invitations: Schema.optionalKey(Schema.Array(Invitation)),
});
export const InvitationOffer = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("workspace"),
    workspaceId: WorkspaceId,
    workspaceName: Schema.String,
    role: InviteRole,
  }),
  Schema.Struct({
    kind: Schema.Literal("document"),
    workspaceId: WorkspaceId,
    workspaceName: Schema.String,
    documentId: DocumentId,
    documentTitle: Schema.String,
    access: GuestAccess,
  }),
]);
export const AccessPerson = Schema.Struct({
  access: Schema.Union([Access, Schema.Literal("none")]),
  email: Schema.String,
  kind: Schema.Literals(["member", "guest"]),
  name: Schema.String,
  reason: Schema.Literals(["owner", "admin", "member-access", "invited"]),
  userId: UserId,
});
export const AccessReply = Schema.Struct({
  invitations: Schema.Array(Invitation),
  memberAccess: MemberAccess,
  people: Schema.Array(AccessPerson),
  visibility: Schema.Literals(["private", "public"]),
});
