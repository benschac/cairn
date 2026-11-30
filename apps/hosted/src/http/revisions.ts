import { DocumentId, HostedApi, StaleAuthorization } from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import { Context, Effect, Schema, Struct } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HostedEnv } from "../env.ts";
import { authorize, authorizeRead, loadFacts } from "../facts.ts";
import { currentPrincipal, Principals } from "../principal.ts";
import { withRoom } from "../room/rpc.ts";
import { authorOf } from "./live.ts";

const factsFor = Effect.fn("revisionFacts")(function* (id: DocumentId) {
  const principal = yield* currentPrincipal;
  const { facts, accessEpoch } = yield* loadFacts(principal, {
    document: id,
    thread: null,
    workspace: null,
  });
  const { ROOMS } = yield* HostedEnv;
  return { principal, facts, accessEpoch, room: ROOMS.getByName(id) };
});
const historian = Effect.fn("historyRoom")(function* (id: DocumentId) {
  const { facts, room } = yield* factsFor(id);
  yield* authorizeRead(facts, { _tag: "document.history" });
  return room;
});
const editor = Effect.fn("revisionEditor")(function* (documentId: DocumentId) {
  const { facts, principal, room, accessEpoch } = yield* factsFor(documentId);
  yield* authorize(facts, { _tag: "document.edit" });
  const epoch = yield* Effect.fromOption(accessEpoch).pipe(Effect.orDie);
  const author = yield* authorOf(principal);
  return { room, writer: { documentId, epoch, author } };
});
export const RevisionsLive = HttpApiBuilder.group(HostedApi, "revisions", (handlers) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<D1Client.D1Client | HostedEnv | Principals>();
    const run = Effect.provideContext(
      Context.pick(D1Client.D1Client, HostedEnv, Principals)(context),
    );
    return handlers
      .handle("save", ({ params, payload }) =>
        editor(params.id).pipe(
          Effect.flatMap(({ room, writer }) =>
            withRoom(room, (client) => client.save(Struct.assign(payload, writer))),
          ),
          Effect.retry({ times: 1, while: Schema.is(StaleAuthorization) }),
          run,
        ),
      )
      .handle("restore", ({ params, payload }) =>
        editor(params.id).pipe(
          Effect.flatMap(({ room, writer }) =>
            withRoom(room, (client) => client.restore(Struct.assign(payload, writer))),
          ),
          Effect.retry({ times: 1, while: Schema.is(StaleAuthorization) }),
          run,
        ),
      )
      .handle("read", ({ params }) =>
        historian(params.id).pipe(
          Effect.flatMap((room) =>
            withRoom(room, (client) => client.readRevision({ id: params.rev })),
          ),
          run,
        ),
      )
      .handle("list", ({ params, query }) =>
        historian(params.id).pipe(
          Effect.flatMap((room) =>
            withRoom(room, (client) => client.listRevisions({ kind: query.kind })),
          ),
          run,
        ),
      );
  }),
);
