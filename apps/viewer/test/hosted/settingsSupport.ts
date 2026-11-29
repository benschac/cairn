import { Agent, Entitlements, Invitation, Member } from "@prddd/contract/hosted";
import { Array, Option, Result, Schema, String, Struct } from "effect";

import { settingsMessage } from "../../src/hosted/settingsUpdate.ts";
import {
  SettingsMessage,
  type Fleet,
  type InvitationOffer,
  type Rejection,
  type Roster,
} from "../../src/hosted/settings.ts";
import { ACME } from "./support.ts";

// What the settings screens' tests share: the people, invitations and agents of a workspace, and
// the answers a stub server gives for them.

/** Ada, who is an admin of the Acme workspace in these tests. */
export const ACME_ADMIN = Struct.assign(ACME, { role: "admin" });

/** Ada as an owner, and as a plain member, of Acme. */
export const ACME_OWNER = Struct.assign(ACME, { role: "owner" });
export const ACME_MEMBER = Struct.assign(ACME, { role: "member" });

/** A member of Acme, as `GET /api/workspaces/:id/members` sends them. */
export const memberOf = (userId: string, name: string, role: "admin" | "member" | "owner") =>
  Schema.decodeUnknownSync(Member)({
    email: `${String.toLowerCase(name)}@example.com`,
    joinedAt: "2026-11-01T10:00:00.000Z",
    name,
    role,
    userId,
    workspaceId: ACME.id,
  });

export const ADA = memberOf("u_ada", "Ada", "admin");
export const OWEN = memberOf("u_owen", "Owen", "owner");
export const MIA = memberOf("u_mia", "Mia", "member");
export const GRACE = memberOf("u_grace", "Grace", "admin");

/** Ada as an owner, and Mia as an admin, which the server answers after a role change. */
export const ADA_OWNER = memberOf("u_ada", "Ada", "owner");
export const MIA_ADMIN = memberOf("u_mia", "Mia", "admin");

/** A pending invitation to Acme. */
export const invitationOf = (id: string, email: string, role: "admin" | "member") =>
  Schema.decodeUnknownSync(Invitation)({
    email,
    expiresAt: "2026-12-06T10:00:00.000Z",
    id,
    invitedBy: "u_ada",
    kind: "workspace",
    role,
    status: "pending",
    workspaceId: ACME.id,
  });

/** What Acme's plan allows and uses, with `allowed` members in the plan and `used` of them taken. */
export const membersEntitlements = (
  allowed: number | null,
  used: number,
  billing: "managed" | "off" = "managed",
) =>
  Schema.decodeUnknownSync(Entitlements)({
    billing,
    graceEndsAt: null,
    limits: { guestsPerPrd: 5, members: allowed, privatePrds: 3, prds: 3, publicPrds: null },
    overLimit: [],
    plan: "free",
    status: "free",
    usage: { members: used, privatePrds: 0, prds: 0, publicPrds: 0 },
  });

/** The roster the Members page lists, with the plan it is on. */
export const rosterOf = (
  members: Roster["members"],
  invitations: Roster["invitations"] = [],
  entitlements: Option.Option<Entitlements> = Option.some(
    membersEntitlements(10, Array.length(members)),
  ),
): Roster => ({ entitlements, invitations, members });

/** `GET /api/workspaces/:id/members` answering. */
export const membersLoaded = (workspace: string, result: Result.Result<Roster, Rejection>) =>
  settingsMessage(SettingsMessage.SettledLoadMembers({ result, workspace }));

/** An agent of Acme acting for `userId` on `documents`. */
export const agentOf = (
  id: string,
  name: string,
  userId: string,
  documents: ReadonlyArray<string>,
  actions: ReadonlyArray<"comment" | "progress" | "read">,
  extra: { readonly lastUsedAt?: string; readonly revokedAt?: string } = {},
) =>
  Schema.decodeUnknownSync(Agent)({
    createdAt: "2026-11-02T10:00:00.000Z",
    for: userId,
    id,
    lastUsedAt: Option.getOrNull(Option.fromUndefinedOr(extra.lastUsedAt)),
    name,
    revokedAt: Option.getOrNull(Option.fromUndefinedOr(extra.revokedAt)),
    scope: { actions, documents },
    workspaceId: ACME.id,
  });

/** `GET /api/workspaces/:id/agents` answering. */
export const agentsLoaded = (workspace: string, result: Result.Result<Fleet, Rejection>) =>
  settingsMessage(SettingsMessage.SettledLoadAgents({ result, workspace }));

/** An invitation as `GET /api/invitations/:token` describes it. */
export const WORKSPACE_OFFER: InvitationOffer = {
  kind: "workspace",
  role: "member",
  workspaceId: ACME.id,
  workspaceName: "Acme",
};

/** A refusal, with the status the API gave. */
export const refusal = (message: string, status = 403): Rejection => ({ message, status });
