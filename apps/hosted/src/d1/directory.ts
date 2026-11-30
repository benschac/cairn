import { D1Client } from "@effect/sql-d1";
import {
  Access,
  InvalidInput,
  NotFound,
  type RevisionBody,
  Document,
  DocumentId,
  newId,
  type UserId,
  type LimitReached,
  type WorkspaceId,
} from "@prddd/contract/hosted";
import { type Facts, decide } from "@prddd/core/policy";
import { Array, DateTime, Effect, Option, Record, Schema, String, Struct } from "effect";
import { entitlementsOf, limitReached } from "../entitlements.ts";
import { AccountSettings } from "../auth.ts";
import { type PlanSettings, planOfWorkspace } from "../plans.ts";

const Row = Document.pipe(
  Schema.fieldsAssign({ current: Schema.fromJsonString(Document.fields.current) }),
);
const projection = `id,workspace_id as "workspaceId",title,visibility,member_access as "memberAccess",
 json_object('prd',current_prd,'spec',current_spec) as current,created_by as "createdBy",
 created_at as "createdAt",updated_at as "updatedAt"`;

export const directory = Effect.gen(function* () {
  const sql = yield* D1Client.D1Client;
  const columns = sql.literal(projection);
  const rows = Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Row)));
  const get = (id: DocumentId) =>
    sql`select ${columns} from documents where id=${id}`.pipe(
      rows,
      Effect.map(Array.head),
      Effect.orDie,
    );
  const ListRow = Row.pipe(Schema.fieldsAssign({ grant: Schema.NullOr(Access) }));
  const list = (workspace: WorkspaceId, q: string, facts: Facts) => {
    const principal = facts.principal;
    const person =
      principal.kind === "user"
        ? principal.userId
        : principal.kind === "agent"
          ? principal.for
          : null;
    const needle = String.toLowerCase(q);
    return sql`select ${columns},(select access from document_grants where document_id=documents.id and user_id=${person}) as "grant"
      from documents where workspace_id=${workspace} order by updated_at desc,id`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(ListRow))),
      Effect.orDie,
      Effect.map(
        Array.map((row) => {
          const document = Struct.omit(row, ["grant"]);
          const grants =
            row.grant === null ? facts.grants : Record.set(facts.grants, row.id, row.grant);
          const access = decide(Struct.assign(facts, { document, grants }), {
            _tag: "document.read",
          });
          return access.allowed && String.includes(needle)(String.toLowerCase(row.title))
            ? Option.some(document)
            : Option.none();
        }),
      ),
      Effect.map(Array.getSomes),
    );
  };
  type Runtime = D1Client.D1Client | PlanSettings | AccountSettings;
  const checkedLimit = Effect.fn("availableDocumentQuota")(function* (workspace: WorkspaceId) {
    const { limits, usage } = yield* entitlementsOf(workspace);
    // loop: return the first quota that refuses this publication.
    for (const dimension of ["prds", "privatePrds"] as const) {
      const allowed = limits[dimension];
      if (allowed !== null && usage[dimension] >= allowed) {
        const error = yield* limitReached(workspace, dimension, usage[dimension], allowed);
        return yield* error;
      }
    }
    return limits;
  });
  const begin = Effect.fn("beginDocument")(function* (
    workspace: WorkspaceId,
    user: UserId,
    clientId: string,
    title: string,
    hash: string,
  ): Effect.fn.Return<DocumentId, LimitReached | InvalidInput, Runtime> {
    const proposed = yield* newId.document;
    const key = Schema.Struct({ id: DocumentId, title: Schema.String, hash: Schema.String });
    const lookup = sql`select document_id as id,title,hash from document_creations
      where workspace_id=${workspace} and user_id=${user} and client_id=${clientId}`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(key))),
      Effect.map(Array.head),
      Effect.orDie,
    );
    let entry = yield* lookup;
    if (Option.isNone(entry)) {
      yield* checkedLimit(workspace).pipe(
        Effect.catch((error) =>
          lookup.pipe(
            Effect.flatMap((winner) => (Option.isSome(winner) ? Effect.void : Effect.fail(error))),
          ),
        ),
      );
      yield* sql`insert into document_creations(workspace_id,user_id,client_id,document_id,title,hash)
        values(${workspace},${user},${clientId},${proposed},${title},${hash})
        on conflict(workspace_id,user_id,client_id) do nothing`.pipe(Effect.orDie);
      entry = yield* lookup;
    }
    const original = yield* Effect.fromOption(entry).pipe(Effect.orDie);
    if (original.title !== title || original.hash !== hash)
      return yield* new InvalidInput({
        field: "clientId",
        message: "This creation ID belongs to a different document request.",
      });
    // A crashed import releases capacity when its lease expires. Accepted documents consume
    // usage in the same transaction that clears the lease, so a slot is never counted twice.
    const { limits } = yield* planOfWorkspace(workspace);
    const held =
      yield* sql`update document_creations set reserved_until=unixepoch()+120 where document_id=${original.id}
       and not exists(select 1 from documents where id=${original.id})
       and exists(select 1 from usage u where u.workspace_id=${workspace}
         and (${limits.prds} is null or u.prds+(select count(*) from document_creations
           where workspace_id=${workspace} and document_id!=${original.id} and reserved_until>unixepoch())<${limits.prds})
         and (${limits.privatePrds} is null or u.private_prds+(select count(*) from document_creations
           where workspace_id=${workspace} and document_id!=${original.id} and reserved_until>unixepoch())<${limits.privatePrds})) returning document_id`.pipe(
        Effect.orDie,
      );
    const published = Array.isReadonlyArrayEmpty(held) ? yield* get(original.id) : Option.none();
    if (Array.isReadonlyArrayEmpty(held) && Option.isNone(published)) {
      yield* refuseWhenLeased(workspace, original.id, limits);
      return yield* begin(workspace, user, clientId, title, hash);
    }
    return original.id;
  });
  /** `LimitReached` when usage and the other creations' live leases leave no slot for `document`. */
  const refuseWhenLeased = Effect.fn("refuseWhenLeased")(function* (
    workspace: WorkspaceId,
    document: DocumentId,
    limits: { readonly prds: number | null; readonly privatePrds: number | null },
  ) {
    const { usage } = yield* entitlementsOf(workspace);
    const reserved = yield* sql<{
      n: number;
    }>`select count(*) as n from document_creations where workspace_id=${workspace} and reserved_until>unixepoch() and document_id!=${document}`.pipe(
      Effect.map(Array.head),
      Effect.map(Option.map((r) => r.n)),
      Effect.map(Option.getOrElse(() => 0)),
      Effect.orDie,
    );
    // loop: report whichever quota was exhausted by concurrent reservations.
    for (const dimension of ["prds", "privatePrds"] as const) {
      const cap = limits[dimension];
      if (cap !== null && usage[dimension] + reserved >= cap)
        return yield* yield* limitReached(workspace, dimension, usage[dimension] + reserved, cap);
    }
    return yield* Effect.void;
  });
  const publish = Effect.fn("publishDocument")(function* (
    workspace: WorkspaceId,
    user: UserId,
    title: string,
    revision: RevisionBody,
  ): Effect.fn.Return<Document, LimitReached | NotFound, Runtime> {
    const { limits } = yield* planOfWorkspace(workspace);
    const at = DateTime.formatIso(revision.at);
    // A creation whose lease ran out takes a slot only when no live lease of another holds it.
    const othersLeased = sql`(select count(*) from document_creations where workspace_id=${workspace} and document_id!=${revision.documentId} and reserved_until>unixepoch())`;
    // Visibility in the directory and both usage counters change in one D1 transaction.
    // A failed room save or interrupted request holds no quota. The creation key names its room on retry.
    yield* sql
      .batch([
        sql`insert into documents(id,workspace_id,title,visibility,member_access,current_prd,created_by,created_at,updated_at)
        select ${revision.documentId},${workspace},${title},'private','edit',${revision.id},${user},${at},${at}
        from usage where workspace_id=${workspace} and exists(select 1 from member m join workspaces w on w.organization_id=m.organizationId where w.id=${workspace} and m.userId=${user}) and (${limits.prds} is null or prds<${limits.prds})
          and (${limits.privatePrds} is null or private_prds<${limits.privatePrds})
          and (exists(select 1 from document_creations where document_id=${revision.documentId} and reserved_until>unixepoch())
            or ((${limits.prds} is null or prds+${othersLeased}<${limits.prds})
              and (${limits.privatePrds} is null or private_prds+${othersLeased}<${limits.privatePrds}))) on conflict(id) do nothing`,
        sql`update usage set prds=prds+1,private_prds=private_prds+1 where workspace_id=${workspace} and changes()=1`,
        sql`update document_creations set reserved_until=0 where document_id=${revision.documentId} and exists(select 1 from documents where id=${revision.documentId})`,
      ])
      .pipe(Effect.orDie);
    const visible = yield* get(revision.documentId);
    if (Option.isSome(visible)) return visible.value;
    const member =
      yield* sql`select 1 from member m join workspaces w on w.organization_id=m.organizationId where w.id=${workspace} and m.userId=${user}`.pipe(
        Effect.orDie,
      );
    if (Array.isReadonlyArrayEmpty(member)) return yield* new NotFound({ message: "Not found." });
    yield* refuseWhenLeased(workspace, revision.documentId, limits);
    return yield* publish(workspace, user, title, revision);
  });
  return { get, list, begin, publish };
});
