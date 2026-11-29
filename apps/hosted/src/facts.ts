import {
  AgentId,
  DocumentId,
  NotFound,
  Principal,
  UserId,
  WorkspaceId,
  type Forbidden,
} from "@prddd/contract/hosted";
import { Facts, denialOf, type Action } from "@prddd/core/policy";
import { D1Client } from "@effect/sql-d1";
import { Effect, Match, Option, Schema, Struct } from "effect";
import { SqlSchema } from "effect/sql";

// The facts `decide` reads for one request (spec.hosted-launch.worker-and-storage, "Facts"), loaded
// from D1 in one query, and how a handler turns a denial into its answer (spec.hosted-launch.policy).

/**
 * What a request names. `null` is a thing it does not name; an ID that does not exist loads as
 * `null` too, so a missing thing and a hidden one get the same answer. Threads live in the room, so
 * the caller passes the thread it read there, or `null`.
 */
export const FactsTarget = Schema.Struct({
  document: Schema.NullOr(DocumentId),
  thread: Facts.fields.thread,
  workspace: Schema.NullOr(WorkspaceId),
});
export type FactsTarget = typeof FactsTarget.Type;

/** A request's facts, and its document's `access_epoch` (spec.hosted-launch.room); none without one. */
export const LoadedFacts = Schema.Struct({
  accessEpoch: Schema.OptionFromNullOr(Schema.Int),
  facts: Schema.fromJsonString(Facts),
});
export type LoadedFacts = typeof LoadedFacts.Type;

/** The query's parameters: the principal and thread go in and come back inside the facts. */
const FactsQuery = Schema.Struct({
  agent: Schema.NullOr(AgentId),
  document: Schema.NullOr(DocumentId),
  person: Schema.NullOr(UserId),
  principal: Schema.fromJsonString(Principal),
  thread: Schema.fromJsonString(Facts.fields.thread),
  workspace: Schema.NullOr(WorkspaceId),
});

/** Whose memberships and grants count: a person's own, an agent's delegating person's, nobody's. */
const personOf = Match.type<Principal>().pipe(
  Match.discriminatorsExhaustive("kind")({
    agent: (agent) => agent.for,
    anonymous: () => null,
    user: (user) => user.userId,
  }),
);

const agentOf = Match.type<Principal>().pipe(
  Match.discriminatorsExhaustive("kind")({
    agent: (agent) => agent.agentId,
    anonymous: () => null,
    user: () => null,
  }),
);

/**
 * Loads `Facts` for `principal` and `target` with one D1 query, which builds the facts as one JSON
 * object that `Facts` decodes. The query goes through the D1 binding without a session, so D1 runs it
 * on the primary and a decision never reads a stale replica. Only the named document's grant is
 * loaded, the only one `decide` reads. A failed query, or a row outside its schema, is a defect.
 */
export const loadFacts = Effect.fn("loadFacts")(function* (
  principal: Principal,
  target: FactsTarget,
) {
  const sql = yield* D1Client.D1Client;
  const load = SqlSchema.findOne({
    Request: FactsQuery,
    Result: LoadedFacts,
    execute: (query) => sql`
      select
        json_object(
          'agent', json((
            select json_object(
              'revoked', json(iif(a.revoked_at is null, 'false', 'true')),
              'scope', json(a.scope),
              'workspaceId', a.workspace_id
            ) from agents a where a.id = ${query.agent}
          )),
          'document', json((
            select json_object(
              'id', d.id, 'memberAccess', d.member_access, 'visibility', d.visibility,
              'workspaceId', d.workspace_id
            ) from documents d where d.id = ${query.document}
          )),
          'grants', json((
            select json_group_object(g.document_id, g.access) from document_grants g
            where g.user_id = ${query.person} and g.document_id = ${query.document}
          )),
          'memberships', json((
            select json_group_object(w.id, m.role)
            from member m join workspaces w on w.organization_id = m.organizationId
            where m.userId = ${query.person}
          )),
          'principal', json(${query.principal}),
          'thread', json(${query.thread}),
          'workspace', json((
            select json_object('id', w.id, 'kind', w.kind) from workspaces w
            where w.id = ${query.workspace}
          ))
        ) as facts,
        (select d.access_epoch from documents d where d.id = ${query.document}) as "accessEpoch"`,
  });
  return yield* load({
    agent: agentOf(principal),
    document: target.document,
    person: personOf(principal),
    principal,
    thread: target.thread,
    workspace: target.workspace,
  }).pipe(Effect.orDie);
});

/**
 * Asks the policy whether `facts.principal` may do `action`, and fails with the answer a denial
 * gets: `NotFound` when the principal cannot read what the action names, `Forbidden` with the
 * reason when it can.
 */
export const authorize = (
  facts: Facts,
  action: Action,
): Effect.Effect<void, NotFound | Forbidden> =>
  Option.match(denialOf(facts, action), { onNone: () => Effect.void, onSome: Effect.fail });

const isNotFound = Schema.is(NotFound);

/**
 * `authorize` for a route that only reads, such as `GET /api/documents/:id/access` under
 * `document.manage`: any denial is the `NotFound` that the same request for IDs that do not exist
 * gets, so a reader who may not see the answer learns nothing from it.
 */
export const authorizeRead = (facts: Facts, action: Action): Effect.Effect<void, NotFound> =>
  Option.match(denialOf(facts, action), {
    onNone: () => Effect.void,
    onSome: () =>
      Effect.fail(
        Option.getOrElse(
          Option.filter(
            denialOf(
              Struct.assign(facts, { document: null, thread: null, workspace: null }),
              action,
            ),
            isNotFound,
          ),
          () => new NotFound({ message: "Not found." }),
        ),
      ),
  });
