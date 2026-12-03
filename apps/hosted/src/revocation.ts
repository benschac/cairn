import { D1Client } from "@effect/sql-d1";
import {
  DocumentId,
  Forbidden,
  StaleAuthorization,
  type WorkspaceId,
  randomId,
} from "@prddd/contract/hosted";
import { Array, DateTime, Effect, Match, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { HostedEnv } from "./env.ts";
import { type RevokeTarget, RevocationNotice } from "./revocation-target.ts";
import { Epoch, withRoom } from "./room/rpc.ts";

const TargetJson = Schema.fromJsonString(RevocationNotice);
const Pending = Schema.Struct({
  id: Schema.String,
  document: DocumentId,
  target: TargetJson,
  epoch: Epoch,
});

/** Each document has its own epoch and acknowledgement. Failed deliveries remain durable for cron. */
export const deliverRevocations = Effect.fn("deliverRevocations")(function* (
  operation: Option.Option<string>,
  scope?: { document?: DocumentId; workspace?: WorkspaceId },
) {
  const sql = yield* D1Client.D1Client;
  const { ROOMS } = yield* HostedEnv;
  // Limit each cron tick while trying every affected room during the original request.
  const read = SqlSchema.findAll({
    Request: Schema.NullOr(Schema.String),
    Result: Pending,
    execute: (key) => sql`
    select id,json_extract(document_ids,'$[0]') as document,principals as target,epoch
    from pending_revocations where (${key} is null or instr(id,${key} || ':') = 1) and (${scope?.document ?? null} is null or json_extract(document_ids,'$[0]')=${scope?.document ?? null}) and (${scope?.workspace ?? null} is null or exists(select 1 from documents d where d.id=json_extract(document_ids,'$[0]') and d.workspace_id=${scope?.workspace ?? null}))
    order by attempts,created_at,id limit case when ${key} is null and ${scope === undefined ? 1 : 0}=1 then 16 else -1 end`,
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
    // Rooms are independent; a removal across many documents should not wait on each in turn.
    { concurrency: 8, discard: true },
  );
});

export const retryRevocations = deliverRevocations(Option.none());

/** How many revocations still wait to be delivered to their rooms. */
export const countPendingRevocations = Effect.gen(function* () {
  const sql = yield* D1Client.D1Client;
  const rows = yield* SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ pending: Schema.Int }),
    execute: () => sql`select count(*) as pending from pending_revocations`,
  })();
  return Array.match(rows, { onEmpty: () => 0, onNonEmpty: ([{ pending }]) => pending });
});

/** The authorized control-plane handler calls this after deciding the mutation on fresh facts. */
export const revoke = Effect.fn("revoke")(function* (
  target: RevokeTarget,
  actor?: string,
  epoch?: number,
) {
  const sql = yield* D1Client.D1Client;
  const operation = yield* Effect.sync(() => randomId("rev"));
  const now = yield* DateTime.now;
  const at = DateTime.formatIso(now);
  const encoded = yield* Schema.encodeEffect(TargetJson)(target);
  const agentManager = (workspace: string, agent: string) =>
    sql`(${actor ?? null} is null or exists(select 1 from agents a join workspaces w on w.id=a.workspace_id join member m on m.organizationId=w.organization_id where a.workspace_id=${workspace} and a.id=${agent} and m.userId=${actor ?? null} and (a.for_user=m.userId or m.role in ('admin','owner'))))`;
  const affected = Match.value(target).pipe(
    Match.discriminatorsExhaustive("kind")({
      member: ({ workspace }) => sql`workspace_id=${workspace}`,
      grant: ({ document }) =>
        sql`id=${document} and (${epoch ?? null} is null or access_epoch=${epoch ?? null})`,
      agent: ({ workspace, agent }) =>
        sql`workspace_id=${workspace} and id in (select j.value from agents a,json_each(a.scope,'$.documents') j where a.id=${agent} and a.workspace_id=${workspace}) and ${agentManager(workspace, agent)}`,
    }),
  );
  const bumpWhere = (condition: typeof affected) =>
    sql`update documents set access_epoch=access_epoch+1 where ${condition}`;
  const enqueueWhere = (
    condition: typeof affected,
  ) => sql`insert into pending_revocations(id,document_ids,principals,epoch,created_at)
    select ${operation} || ':' || id,json_array(id),${encoded},access_epoch,${at} from documents where ${condition}`;
  yield* Match.value(target).pipe(
    Match.discriminatorsExhaustive("kind")({
      member: ({ workspace, user }) =>
        Effect.gen(function* () {
          const organization = sql`(select organization_id from workspaces where id=${workspace})`;
          const member = sql`organizationId=${organization} and userId=${user}`;
          const removable = sql`exists(select 1 from member where ${member} and (${actor ?? null} is null or exists(select 1 from member caller where caller.organizationId=${organization} and caller.userId=${actor ?? null} and (caller.role='owner' or (caller.role='admin' and member.role!='owner')))) and
          (role!='owner' or exists(select 1 from member where organizationId=${organization} and role='owner' and userId!=${user})))`;
          // D1 serializes the batch. Keep the membership until its dependent rows are updated so
          // every statement observes the same last-owner decision. Reserve pending invitations' seats.
          const [, , , , , , , , , refused] = yield* sql.batch([
            bumpWhere(sql`${affected} and ${removable}`),
            enqueueWhere(sql`${affected} and ${removable}`),
            sql`update document_invitations set status='revoked' where workspace_id=${workspace} and status='pending' and lower(email)=(select lower(email) from user where id=${user}) and ${removable}`,
            sql`delete from document_grants where user_id=${user} and document_id in (select id from documents where workspace_id=${workspace}) and ${removable}`,
            sql`update agents set revoked_at=coalesce(revoked_at,${at}) where workspace_id=${workspace} and for_user=${user} and ${removable}`,
            // An invitation the person sent carries their authority, which ends here.
            sql`update workspace_invitations set status='revoked' where workspace_id=${workspace} and invited_by=${user} and status='pending' and ${removable}`,
            sql`update document_invitations set status='revoked' where workspace_id=${workspace} and invited_by=${user} and status='pending' and ${removable}`,
            sql`delete from member where ${member} and ${removable}`,
            sql`update usage set members=max(members-1,0) where workspace_id=${workspace} and changes()=1`,
            sql`select 1 from member where ${member}`,
          ]);
          return yield* Array.isReadonlyArrayNonEmpty(refused)
            ? Effect.fail(new Forbidden({ message: "The last workspace owner cannot be removed." }))
            : Effect.void;
        }),
      grant: ({ document, user }) =>
        Effect.gen(function* () {
          const [permitted] = yield* sql.batch([
            sql`select 1 from documents where ${affected}`,
            sql`delete from document_grants where document_id=${document} and user_id=${user} and exists(select 1 from documents where ${affected})`,
            bumpWhere(sql`id=${document} and changes()=1`),
            enqueueWhere(sql`id=${document} and changes()=1`),
          ]);
          if (Array.isReadonlyArrayEmpty(permitted))
            return yield* new StaleAuthorization({ message: "Access changed. Retry the removal." });
          return yield* Effect.void;
        }),
      agent: ({ agent, workspace }) =>
        Effect.gen(function* () {
          const allowed = sql`id=${agent} and workspace_id=${workspace} and ${agentManager(workspace, agent)}`;
          const [permitted] = yield* sql.batch([
            sql`select 1 from agents where ${allowed}`,
            sql`update agents set revoked_at=${at} where ${allowed} and revoked_at is null`,
            bumpWhere(sql`${affected} and changes()=1`),
            enqueueWhere(sql`${affected} and changes()>0`),
          ]);
          if (Array.isReadonlyArrayEmpty(permitted))
            return yield* new Forbidden({ message: "Agent management access changed." });
          return yield* Effect.void;
        }),
    }),
  );
  yield* deliverRevocations(Option.some(operation));
});
