import {
  Agent,
  AgentScope,
  Forbidden,
  InvalidInput,
  newId,
  NotFound,
  Unauthenticated,
  type AgentId,
  type WorkspaceId,
} from "@prddd/contract/hosted";
import { Array, DateTime, Effect, Option, Redacted, Schema } from "effect";
import { Digest } from "effect/crypto";
import { authorize, authorizeRead, loadFacts } from "./facts.ts";
import { currentPrincipal, agentToken, secretHashOf, SECRET_BYTES } from "./principal.ts";
import { HostedEnv } from "./env.ts";
import { revoke } from "./revocation.ts";

const projection = `a.id,a.name,a.for_user as "for",a.workspace_id as workspaceId,a.scope,a.created_at as createdAt,a.revoked_at as revokedAt,a.last_used_at as lastUsedAt`;
const row = Agent.pipe(Schema.fieldsAssign({ scope: Schema.fromJsonString(AgentScope) }));
const missing = () => new NotFound({ message: "No such workspace or agent." });
/** Each scoped document costs a facts query when the agent is made, so a scope names at most this many. */
const MAX_SCOPED_DOCUMENTS = 100;
const workspaceUser = Effect.fn("workspaceAgentUser")(function* (id: WorkspaceId) {
  const principal = yield* currentPrincipal;
  if (principal.kind === "agent")
    return yield* new Forbidden({ message: "Only a person can manage agents." });
  if (principal.kind !== "user")
    return yield* new Unauthenticated({ message: "Sign in to manage your agents." });
  const { facts } = yield* loadFacts(principal, { workspace: id, document: null, thread: null });
  yield* authorizeRead(facts, { _tag: "workspace.read" });
  return principal;
});
export const listAgents = Effect.fn("listAgents")(function* (id: WorkspaceId) {
  const user = yield* workspaceUser(id);
  const { DB } = yield* HostedEnv;
  const found = yield* Effect.promise(() =>
    DB.prepare(
      `select ${projection} from agents a join workspaces w on w.id=a.workspace_id join member m on m.organizationId=w.organization_id where w.id=? and m.userId=? and (m.role in ('admin','owner') or a.for_user=m.userId) order by a.created_at,a.id`,
    )
      .bind(id, user.userId)
      .all(),
  );
  return yield* Schema.decodeUnknownEffect(Schema.Array(row))(found.results).pipe(Effect.orDie);
});
export const createAgent = Effect.fn("createAgent")(function* (
  workspace: WorkspaceId,
  name: string,
  scope: AgentScope,
) {
  const principal = yield* workspaceUser(workspace);
  if (Array.length(scope.documents) > MAX_SCOPED_DOCUMENTS)
    return yield* new InvalidInput({
      field: "scope.documents",
      message: `An agent's scope names at most ${MAX_SCOPED_DOCUMENTS} documents.`,
    });
  const documents = Array.dedupe(scope.documents);
  const checked = yield* Effect.forEach(documents, (id) =>
    Effect.gen(function* () {
      const { facts, accessEpoch } = yield* loadFacts(principal, {
        workspace,
        document: id,
        thread: null,
      });
      yield* authorize(facts, { _tag: "agent.create", actions: scope.actions });
      return { id, epoch: Option.getOrNull(accessEpoch) };
    }),
  );
  const { DB } = yield* HostedEnv;
  const epochs = yield* Schema.encodeEffect(
    Schema.fromJsonString(
      Schema.Array(Schema.Struct({ id: Schema.String, epoch: Schema.NullOr(Schema.Int) })),
    ),
  )(checked).pipe(Effect.orDie);
  const id = yield* newId.agent;
  const secret = yield* Effect.sync(() => crypto.getRandomValues(new Uint8Array(SECRET_BYTES)));
  const digest = yield* secretHashOf(secret).pipe(
    Effect.provide(Digest.layerWebCrypto),
    Effect.orDie,
  );
  const now = yield* DateTime.now;
  const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(AgentScope))(scope).pipe(
    Effect.orDie,
  );
  const inserted = yield* Effect.promise(() =>
    DB.prepare(`insert into agents(id,workspace_id,name,for_user,scope,token_hash,created_at)
 select ?,?,?,?,?,?,? where exists(select 1 from member m join workspaces w on w.organization_id=m.organizationId where w.id=? and m.userId=?)
 and not exists(select 1 from json_each(?) j left join documents d on d.id=json_extract(j.value,'$.id') where d.id is null or d.workspace_id!=? or d.access_epoch!=json_extract(j.value,'$.epoch'))`)
      .bind(
        id,
        workspace,
        name,
        principal.userId,
        encoded,
        digest,
        DateTime.formatIso(now),
        workspace,
        principal.userId,
        epochs,
        workspace,
      )
      .run(),
  );
  if (inserted.meta.changes !== 1) return yield* missing();
  return {
    agent: {
      id,
      name,
      scope,
      for: principal.userId,
      workspaceId: workspace,
      createdAt: now,
      revokedAt: null,
      lastUsedAt: null,
    },
    token: Redacted.value(agentToken(id, secret)),
  };
});
export const revokeAgent = Effect.fn("revokeAgent")(function* (
  workspace: WorkspaceId,
  agent: AgentId,
) {
  const principal = yield* workspaceUser(workspace);
  const { DB } = yield* HostedEnv;
  const allowed = yield* Effect.promise(() =>
    DB.prepare(
      `select 1 as ok from agents a join workspaces w on w.id=a.workspace_id join member m on m.organizationId=w.organization_id where a.id=? and w.id=? and m.userId=? and (m.role in ('owner','admin') or a.for_user=m.userId)`,
    )
      .bind(agent, workspace, principal.userId)
      .first<number>("ok"),
  );
  if (allowed === null) return yield* missing();
  return yield* revoke({ kind: "agent", workspace, agent }, principal.userId).pipe(
    Effect.catch((e) => (Schema.is(Forbidden)(e) ? Effect.fail(e) : Effect.die(e))),
    Effect.asVoid,
  );
});
