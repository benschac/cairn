import { DocumentId, UserId, WorkspaceId, AgentId, type Principal } from "@prddd/contract/hosted";
import { Schema } from "effect";

/** The grant withdrawn in the control plane, persisted so cron can retry room notifications. */
export const RevokeTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("member"), workspace: WorkspaceId, user: UserId }),
  Schema.Struct({ kind: Schema.Literal("grant"), document: DocumentId, user: UserId }),
  Schema.Struct({ kind: Schema.Literal("agent"), workspace: WorkspaceId, agent: AgentId }),
]);
export type RevokeTarget = typeof RevokeTarget.Type;

const VisibilityChange = Schema.Struct({
  kind: Schema.Literal("visibility"),
  document: DocumentId,
  visibility: Schema.Literals(["private", "public"]),
});
export const RevocationNotice = Schema.Union([
  RevokeTarget,
  VisibilityChange,
  Schema.Struct({ kind: Schema.Literal("access"), document: DocumentId }),
]);
export type RevocationNotice = typeof RevocationNotice.Type;

export const affectedPrincipal = (target: RevocationNotice, principal: Principal) =>
  target.kind === "visibility" ||
  target.kind === "access" ||
  (target.kind === "agent"
    ? principal.kind === "agent" && principal.agentId === target.agent
    : principal.kind === "user"
      ? principal.userId === target.user
      : principal.kind === "agent" && principal.for === target.user);
