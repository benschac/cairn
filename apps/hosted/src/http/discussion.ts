import { D1Client } from "@effect/sql-d1";
import { HostedApi, NotFound, type DocumentId } from "@prddd/contract/hosted";
import type { NoteId } from "@prddd/contract";
import { decide } from "@prddd/core/policy";
import { Context, Effect, Equal } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HostedEnv } from "../env.ts";
import { authorize, authorizeRead, loadFacts } from "../facts.ts";
import { currentPrincipal, Principals } from "../principal.ts";
import { withRoom } from "../room/rpc.ts";
import { authorOf } from "./live.ts";

const missing = () => new NotFound({ message: "Not found." });
const access = Effect.fn("discussion.access")(function* (id: DocumentId) {
  const principal = yield* currentPrincipal;
  const check = loadFacts(principal, { document: id, workspace: null, thread: null });
  const { facts, accessEpoch } = yield* check;
  yield* authorizeRead(facts, { _tag: "document.read" });
  const epoch = yield* Effect.fromOption(accessEpoch).pipe(Effect.mapError(missing));
  const { ROOMS } = yield* HostedEnv;
  const confirm = Effect.gen(function* () {
    const current = yield* check;
    yield* authorizeRead(current.facts, { _tag: "document.read" });
    return yield* Equal.equals(current.accessEpoch, accessEpoch)
      ? Effect.void
      : Effect.fail(missing());
  });
  return {
    room: ROOMS.getByName(id),
    principal,
    facts,
    epoch,
    history: decide(facts, { _tag: "document.history" }).allowed,
    confirm,
  };
});
const writer = Effect.fn("discussion.writer")(function* (id: DocumentId) {
  const a = yield* access(id);
  yield* authorize(a.facts, { _tag: "document.comment" });
  return { ...a, actor: { author: yield* authorOf(a.principal), epoch: a.epoch, documentId: id } };
});
const status = (id: DocumentId, root: NoteId, resolved: boolean) =>
  Effect.gen(function* () {
    const a = yield* writer(id);
    const comment = yield* withRoom(a.room, (client) =>
      client.discussionComment({ note: root, history: true }),
    );
    if (comment.thread !== root) return yield* missing();
    yield* authorize(
      { ...a.facts, thread: { rootAuthor: comment.author.principal } },
      { _tag: "thread.resolve" },
    );
    return yield* withRoom(a.room, (client) =>
      client.discussionStatus({ ...a.actor, root, resolved, history: a.history }),
    ).pipe(Effect.tap(() => a.confirm));
  });
export const DiscussionLive = HttpApiBuilder.group(HostedApi, "discussion", (handlers) =>
  Effect.gen(function* () {
    const ctx = yield* Effect.context<HostedEnv | Principals | D1Client.D1Client>();
    const run = Effect.provideContext(Context.pick(HostedEnv, Principals, D1Client.D1Client)(ctx));
    return handlers
      .handle("list", ({ params }) =>
        Effect.gen(function* () {
          const a = yield* access(params.id);
          return yield* withRoom(a.room, (c) => c.discussionList({ history: a.history })).pipe(
            Effect.tap(() => a.confirm),
          );
        }).pipe(run),
      )
      .handle("thread", ({ params }) =>
        Effect.gen(function* () {
          const a = yield* access(params.id);
          return yield* withRoom(a.room, (c) =>
            c.discussionThread({ root: params.root, history: a.history }),
          ).pipe(Effect.tap(() => a.confirm));
        }).pipe(run),
      )
      .handle("comment", ({ params }) =>
        Effect.gen(function* () {
          const a = yield* access(params.id);
          return yield* withRoom(a.room, (c) =>
            c.discussionComment({ note: params.note, history: a.history }),
          ).pipe(Effect.tap(() => a.confirm));
        }).pipe(run),
      )
      .handle("start", ({ params, payload }) =>
        Effect.gen(function* () {
          const a = yield* writer(params.id);
          return yield* withRoom(a.room, (c) =>
            c.discussionInsert({ ...a.actor, ...payload, history: a.history }),
          ).pipe(Effect.tap(() => a.confirm));
        }).pipe(run),
      )
      .handle("reply", ({ params, payload }) =>
        Effect.gen(function* () {
          const a = yield* writer(params.id);
          return yield* withRoom(a.room, (c) =>
            c.discussionInsert({ ...a.actor, ...payload, root: params.root, history: a.history }),
          ).pipe(Effect.tap(() => a.confirm));
        }).pipe(run),
      )
      .handle("edit", ({ params, payload }) =>
        Effect.gen(function* () {
          const a = yield* writer(params.id);
          return yield* withRoom(a.room, (c) =>
            c.discussionEdit({ ...a.actor, ...payload, note: params.note }),
          ).pipe(Effect.tap(() => a.confirm));
        }).pipe(run),
      )
      .handle("resolve", ({ params }) => status(params.id, params.root, true).pipe(run))
      .handle("reopen", ({ params }) => status(params.id, params.root, false).pipe(run));
  }),
);
