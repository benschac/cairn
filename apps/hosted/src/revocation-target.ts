import { DocumentId, UserId, WorkspaceId, AgentId, type Principal } from "@prddd/contract/hosted";
import { Match, Schema } from "effect";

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

/** Whether `principal` is `user` or one of their agents. */
const actsFor = (user: UserId, principal: Principal) =>
  Match.value(principal).pipe(
    Match.discriminatorsExhaustive("kind")({
      user: ({ userId }) => userId === user,
      agent: (agent) => agent.for === user,
      anonymous: () => false,
    }),
  );

export const affectedPrincipal = (target: RevocationNotice, principal: Principal) =>
  Match.value(target).pipe(
    Match.discriminatorsExhaustive("kind")({
      visibility: () => true,
      access: () => true,
      agent: ({ agent }) => principal.kind === "agent" && principal.agentId === agent,
      member: ({ user }) => actsFor(user, principal),
      grant: ({ user }) => actsFor(user, principal),
    }),
  );
