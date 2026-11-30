import { D1Client } from "@effect/sql-d1";
import { HostedApi, InvalidInput, NotFound } from "@prddd/contract/hosted";
import { safeRemote } from "@prddd/contract";
import { Context, DateTime, Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HostedEnv } from "../env.ts";
import { authorize, loadFacts } from "../facts.ts";
import { currentPrincipal, Principals } from "../principal.ts";

export const ConnectionsLive = HttpApiBuilder.group(HostedApi, "connections", (handlers) =>
  Effect.gen(function* () {
    const ctx = yield* Effect.context<HostedEnv | D1Client.D1Client | Principals>();
    const run = Effect.provideContext(Context.pick(HostedEnv, D1Client.D1Client, Principals)(ctx));
    return handlers.handle("record", ({ params, payload }) =>
      Effect.gen(function* () {
        const principal = yield* currentPrincipal;
        const { facts, accessEpoch } = yield* loadFacts(principal, {
          document: params.id,
          workspace: null,
          thread: null,
        });
        yield* authorize(facts, { _tag: "document.edit" });
        if (principal.kind !== "user" || Option.isNone(accessEpoch))
          return yield* new NotFound({ message: "Not found." });
        if (payload.remoteUrl !== null && safeRemote(payload.remoteUrl) !== payload.remoteUrl)
          return yield* new InvalidInput({
            message: "Use a credential-free repository URL.",
            field: "remoteUrl",
          });
        const { DB } = yield* HostedEnv;
        const at = yield* Effect.map(DateTime.now, DateTime.formatIso);
        const written = yield* Effect.promise(() =>
          DB.prepare(`insert into connections(document_id,remote_url,connected_by,at)
      select id,?,?,? from documents where id=? and access_epoch=?
      on conflict(document_id) do update set remote_url=excluded.remote_url,connected_by=excluded.connected_by,at=excluded.at`)
            .bind(payload.remoteUrl, principal.userId, at, params.id, accessEpoch.value)
            .run(),
        );
        if (written.meta.changes !== 1) return yield* new NotFound({ message: "Not found." });
        return yield* Effect.void;
      }).pipe(run),
    );
  }),
);
