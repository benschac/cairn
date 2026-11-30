import { D1Client } from "@effect/sql-d1";
import {
  HostedApi,
  NotFound,
  SharedTrace,
  StaleAuthorization,
  PublicPlanRecord,
  type DocumentId,
  type PlanUpload,
} from "@prddd/contract/hosted";
import { decide } from "@prddd/core/policy";
import { Context, Effect, Equal, Option, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HostedEnv } from "../env.ts";
import { authorize, authorizeRead, loadFacts } from "../facts.ts";
import { currentPrincipal, Principals } from "../principal.ts";
import { publicTraceOf } from "../public-trace.ts";
import { withRoom } from "../room/rpc.ts";
import { authorOf } from "./live.ts";
const factsOf = Effect.fn("planFacts")(function* (document: DocumentId) {
  const principal = yield* currentPrincipal;
  const loaded = yield* loadFacts(principal, { document, workspace: null, thread: null });
  return { principal, ...loaded };
});
const upload = Effect.fn("uploadHostedPlan")(function* (id: DocumentId, input: PlanUpload) {
  const { principal, facts, accessEpoch } = yield* factsOf(id);
  yield* authorize(facts, { _tag: "plan.write" });
  if (Option.isNone(accessEpoch)) return yield* new NotFound({ message: "No such document." });
  const author = yield* authorOf(principal);
  const { ROOMS } = yield* HostedEnv;
  return yield* withRoom(ROOMS.getByName(id), (client) =>
    client.uploadPlan({ ...input, author, documentId: id, epoch: accessEpoch.value }),
  );
});
const read = Effect.fn("readHostedPlan")(function* (id: DocumentId) {
  const { facts, accessEpoch } = yield* factsOf(id);
  yield* authorizeRead(facts, { _tag: "document.read" });
  const { ROOMS } = yield* HostedEnv;
  const { snapshot, record } = yield* withRoom(ROOMS.getByName(id), (client) => client.readPlan());
  const latest = yield* factsOf(id);
  yield* authorizeRead(latest.facts, { _tag: "document.read" });
  if (!Equal.equals(accessEpoch, latest.accessEpoch))
    return yield* new NotFound({ message: "No such document." });
  const internal = decide(latest.facts, { _tag: "document.history" }).allowed;
  const encoded = internal
    ? yield* Schema.encodeEffect(SharedTrace)(snapshot).pipe(Effect.orDie)
    : yield* publicTraceOf(snapshot);
  const json = yield* Schema.decodeUnknownEffect(Schema.Json)(encoded).pipe(Effect.orDie);
  const projected = internal
    ? record
    : yield* Schema.decodeUnknownEffect(Schema.toType(PublicPlanRecord))(record).pipe(Effect.orDie);
  return { record: projected, snapshot: json };
});
export const PlansLive = HttpApiBuilder.group(HostedApi, "plans", (handlers) =>
  Effect.gen(function* () {
    const ctx = yield* Effect.context<D1Client.D1Client | HostedEnv | Principals>();
    const run = Effect.provideContext(Context.pick(D1Client.D1Client, HostedEnv, Principals)(ctx));
    return handlers
      .handle("upload", ({ params, payload }) =>
        upload(params.id, payload).pipe(
          Effect.retry({ times: 1, while: Schema.is(StaleAuthorization) }),
          run,
        ),
      )
      .handle("read", ({ params }) => read(params.id).pipe(run));
  }),
);
