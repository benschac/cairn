import { D1Client } from "@effect/sql-d1";
import { DocumentId, randomId } from "@prddd/contract/hosted";
import { DateTime, Effect, Match, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { HostedEnv } from "./env.ts";
import { RevokeTarget } from "./revocation-target.ts";
import { Epoch, withRoom } from "./room/rpc.ts";

const TargetJson = Schema.fromJsonString(RevokeTarget);
const Pending = Schema.Struct({
  id: Schema.String,
  document: DocumentId,
  target: TargetJson,
  epoch: Epoch,
});

/** Each document has its own epoch and acknowledgement. Failed deliveries remain durable for cron. */
const deliver = Effect.fn("deliverRevocations")(function* (operation: Option.Option<string>) {
  const sql = yield* D1Client.D1Client;
  const { ROOMS } = yield* HostedEnv;
  // Limit each cron tick while trying every affected room during the original request.
  const read = SqlSchema.findAll({
    Request: Schema.NullOr(Schema.String),
    Result: Pending,
    execute: (key) => sql`
    select id,json_extract(document_ids,'$[0]') as document,principals as target,epoch
    from pending_revocations where ${key} is null or instr(id,${key} || ':') = 1
    order by attempts,created_at,id limit case when ${key} is null then 16 else -1 end`,
  });
  const rows = yield* read(Option.getOrNull(operation));
  yield* Effect.forEach(
    rows,
    ({ id, document, epoch, target }) =>
      withRoom(ROOMS.getByName(document), (client) =>
        client.revoked({ document, epoch, target }),
      ).pipe(
        Effect.matchCauseEffect({
          onFailure: () => sql`update pending_revocations set attempts=attempts+1 where id=${id}`,
          onSuccess: () => sql`delete from pending_revocations where id=${id}`,
        }),
      ),
    { discard: true },
  );
});

export const retryRevocations = deliver(Option.none());

/** The authorized control-plane handler calls this after deciding the mutation on fresh facts. */
export const revoke = Effect.fn("revoke")(function* (target: RevokeTarget) {
  const sql = yield* D1Client.D1Client;
  const operation = yield* Effect.sync(() => randomId("rev"));
  const now = yield* DateTime.now;
  const at = DateTime.formatIso(now);
  const encoded = yield* Schema.encodeEffect(TargetJson)(target);
  const affected = Match.value(target).pipe(
    Match.discriminatorsExhaustive("kind")({
      member: ({ workspace }) => sql`workspace_id=${workspace}`,
      grant: ({ document }) => sql`id=${document}`,
      agent: ({ workspace, agent }) =>
        sql`workspace_id=${workspace} and id in (select j.value from agents a,json_each(a.scope,'$.documents') j where a.id=${agent} and a.workspace_id=${workspace})`,
    }),
  );
  const bump = sql`update documents set access_epoch=access_epoch+1 where ${affected}`;
  const enqueue = sql`insert into pending_revocations(id,document_ids,principals,epoch,created_at)
    select ${operation} || ':' || id,json_array(id),${encoded},access_epoch,${at} from documents where ${affected}`;
  yield* Match.value(target).pipe(
    Match.discriminatorsExhaustive("kind")({
      member: ({ workspace, user }) =>
        sql.batch([
          sql`delete from member where userId=${user} and organizationId=(select organization_id from workspaces where id=${workspace})`,
          sql`delete from document_grants where user_id=${user} and document_id in (select id from documents where workspace_id=${workspace})`,
          sql`update agents set revoked_at=coalesce(revoked_at,${at}) where workspace_id=${workspace} and for_user=${user}`,
          sql`update usage set members=(select count(*) from member where organizationId=(select organization_id from workspaces where id=${workspace})) where workspace_id=${workspace}`,
          bump,
          enqueue,
        ]),
      grant: ({ document, user }) =>
        sql.batch([
          sql`delete from document_grants where document_id=${document} and user_id=${user}`,
          bump,
          enqueue,
        ]),
      agent: ({ agent, workspace }) =>
        sql.batch([
          sql`update agents set revoked_at=coalesce(revoked_at,${at}) where id=${agent} and workspace_id=${workspace}`,
          bump,
          enqueue,
        ]),
    }),
  );
  yield* deliver(Option.some(operation));
});
