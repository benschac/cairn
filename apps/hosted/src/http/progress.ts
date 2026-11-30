import { Forbidden, NotFound, type DocumentId } from "@prddd/contract/hosted";
import { Array, Effect, Option, String } from "effect";
import { HostedEnv } from "../env.ts";
import { authorize, loadFacts } from "../facts.ts";
import { currentPrincipal } from "../principal.ts";
import { RoomEvent, withRoom } from "../room/rpc.ts";
import { authorOf } from "./live.ts";

export const progress = Effect.fn("progress")(function* (
  id: DocumentId,
  events: readonly (typeof RoomEvent.Type)[],
) {
  const principal = yield* currentPrincipal;
  const { facts, accessEpoch } = yield* loadFacts(principal, {
    document: id,
    workspace: null,
    thread: null,
  });
  yield* authorize(facts, { _tag: "progress.write" });
  if (Option.isNone(accessEpoch)) return yield* new NotFound({ message: "No such document." });
  if (
    principal.kind === "agent" &&
    Array.some(events, (e) => String.startsWith("human:")(e.event.actor))
  )
    return yield* new Forbidden({ message: "An agent cannot claim a human actor." });
  const author = yield* authorOf(principal);
  const actor =
    principal.kind === "agent"
      ? (`agent:${principal.agentId}` as const)
      : (`human:${author.name}` as const);
  const { ROOMS } = yield* HostedEnv;
  return yield* withRoom(ROOMS.getByName(id), (client) =>
    client.appendEvents({
      epoch: accessEpoch.value,
      events: Array.map(events, (e) => ({ id: e.id, event: { ...e.event, actor } })),
    }),
  );
});
