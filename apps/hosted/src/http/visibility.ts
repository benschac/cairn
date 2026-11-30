import { D1Client } from "@effect/sql-d1";
import {
  type DocumentId,
  HostedApi,
  InvalidInput,
  NotFound,
  randomId,
  type Document,
  StaleAuthorization,
} from "@prddd/contract/hosted";
import { Context, DateTime, Effect, Option, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AccountSettings } from "../auth.ts";
import { directory } from "../d1/directory.ts";
import { HostedEnv } from "../env.ts";
import { entitlementsOf, limitReached } from "../entitlements.ts";
import { authorize, loadFacts } from "../facts.ts";
import { PlanSettings } from "../plans.ts";
import { currentPrincipal, Principals } from "../principal.ts";
import { deliverRevocations } from "../revocation.ts";
import { withRoom } from "../room/rpc.ts";

const update = Effect.fn("changeVisibility")(function* (
  id: DocumentId,
  next: Document["visibility"],
) {
  const principal = yield* currentPrincipal;
  const { facts, accessEpoch } = yield* loadFacts(principal, {
    document: id,
    workspace: null,
    thread: null,
  });
  yield* authorize(facts, { _tag: "document.manage" });
  const { get } = yield* directory;
  const document = yield* get(id).pipe(
    Effect.flatMap(Effect.fromOption),
    Effect.mapError(() => new NotFound({ message: "Not found." })),
  );
  if (document.visibility === next) return yield* Effect.void;
  const epoch = yield* Effect.fromOption(accessEpoch).pipe(Effect.orDie);
  const { DB, ROOMS } = yield* HostedEnv;
  const { limits } = yield* entitlementsOf(document.workspaceId);
  const operation = randomId("vis");
  const now = yield* DateTime.now;
  const at = DateTime.formatIso(now);
  const increment = next === "public" ? 1 : -1;
  const edits = [
    DB.prepare(`update documents set visibility=?,access_epoch=access_epoch+1 where id=? and visibility=? and access_epoch=? and current_prd=?
      and (?='private' or ? is null or (select public_prds from usage where workspace_id=documents.workspace_id)<?)`).bind(
      next,
      id,
      document.visibility,
      epoch,
      document.current.prd,
      next,
      limits.publicPrds,
      limits.publicPrds,
    ),
    DB.prepare(
      "update usage set public_prds=public_prds+?,private_prds=private_prds-? where workspace_id=? and changes()=1",
    ).bind(increment, increment, document.workspaceId),
    DB.prepare(`insert into pending_revocations(id,document_ids,principals,epoch,created_at)
       select ?,json_array(?),json_object('kind','visibility','document',?,'visibility',?),?,? where changes()=1`).bind(
      operation + ":" + id,
      id,
      id,
      next,
      epoch + 1,
      at,
    ),
  ];
  if (next === "public") {
    // Queue indexing with publication. The authoritative room refreshes its own head, including
    // a save whose directory mirror was interrupted before the visibility transition.
    edits.push(
      DB.prepare(
        "insert or ignore into public_search_backfill(document_id) select id from documents where id=? and visibility='public'",
      ).bind(id),
    );
  } else {
    edits.push(
      DB.prepare(
        "delete from public_search where document_id=? and exists(select 1 from documents where id=? and visibility='private')",
      ).bind(id, id),
    );
  }
  const [changed] = yield* Effect.promise(() => DB.batch(edits));
  if (changed?.meta.changes !== 1) {
    const standing = yield* entitlementsOf(document.workspaceId);
    const max = standing.limits.publicPrds;
    if (next === "public" && max !== null && standing.usage.publicPrds >= max)
      return yield* yield* limitReached(
        document.workspaceId,
        "publicPrds",
        standing.usage.publicPrds,
        max,
      );
    return yield* new StaleAuthorization({ message: "The document changed. Retry." });
  }
  if (next === "public")
    // The visibility is committed. A room that cannot index now leaves the backfill row for cron.
    yield* withRoom(ROOMS.getByName(id), (client) => client.refreshPublicIndex()).pipe(
      Effect.andThen(
        Effect.promise(() =>
          DB.prepare("delete from public_search_backfill where document_id=?").bind(id).run(),
        ),
      ),
      Effect.catchCause((cause) => Effect.logWarning("Deferred public search body", id, cause)),
    );
  return yield* deliverRevocations(Option.some(operation)).pipe(Effect.orDie);
});
export const VisibilityLive = HttpApiBuilder.group(HostedApi, "visibility", (handlers) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<
      HostedEnv | D1Client.D1Client | Principals | PlanSettings | AccountSettings
    >();
    const run = Effect.provideContext(
      Context.pick(
        HostedEnv,
        D1Client.D1Client,
        Principals,
        PlanSettings,
        AccountSettings,
      )(services),
    );
    return handlers.handle("change", ({ params, payload }) =>
      Effect.gen(function* () {
        if (payload.visibility === "public" && payload.acknowledged !== true)
          return yield* new InvalidInput({
            field: "acknowledged",
            message: "Acknowledge that anyone can find and read this PRD.",
          });
        return yield* update(params.id, payload.visibility).pipe(
          Effect.retry({ times: 1, while: Schema.is(StaleAuthorization) }),
        );
      }).pipe(run),
    );
  }),
);
