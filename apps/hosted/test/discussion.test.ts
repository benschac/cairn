import { env } from "cloudflare:workers";
import { Comment, Document, RevisionBody, RoomMessage, ThreadView } from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { Array, Effect, Option, Order, Queue, Schema } from "effect";
import { address, answerOf, migrate, post, signIn, send, origin, web } from "./hosted-fixture.ts";
const request = Effect.fn("discussionRequest")(function* (
  url: string,
  method: string,
  body: unknown,
  headers: Record<string, string>,
) {
  const txt = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(body);
  return yield* Effect.promise(() =>
    web.handler(
      new Request(origin + url, {
        method,
        headers: { origin, "content-type": "application/json", ...headers },
        body: txt,
      }),
    ),
  );
});
const threadSocket = Effect.fn("threadSocket")(function* (base: string, cookie = "") {
  const r = yield* send(base + "/live", { cookie, upgrade: "websocket" });
  const socket = yield* Effect.fromOption(Option.fromNullOr(r.webSocket));
  const messages = yield* Queue.unbounded<ThreadView>();
  const decode = Schema.decodeUnknownOption(Schema.fromJsonString(RoomMessage));
  socket.addEventListener("message", ({ data }) =>
    Option.map(decode(data), (m) => {
      if (m.type === "thread") Queue.offerUnsafe(messages, m.thread);
    }),
  );
  socket.accept();
  return { socket, thread: Queue.take(messages) };
});
it.effect(
  "persists concurrent replies and checks edit versions, author, gate permissions and historical text",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("discussion"));
      const workspace = "/api/workspaces/" + owner.workspaceId;
      const doc = (yield* post(
        workspace + "/documents",
        {
          title: "Discussion",
          markdown: "# Title {#prd.title}\n\nOriginal phrase.",
          clientId: "new",
        },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Document)))).body;
      const base = "/api/documents/" + doc.id;
      const threads = base + "/threads";
      const anchor = {
        document: doc.id,
        on: "prd",
        revision: doc.current.prd,
        section: "prd.title",
        quote: "Original phrase.",
      };
      const payload = { anchor, body: "Start here", clientId: "root" };
      const start = () =>
        post(threads, payload, owner.cookie).pipe(Effect.flatMap(answerOf(Comment)));
      expect(
        (yield* post(
          threads,
          { ...payload, anchor: { ...anchor, quote: "Missing" } },
          owner.cookie,
        )).status,
      ).toBe(400);
      const root = (yield* start()).body;
      expect((yield* start()).body.id).toBe(root.id);
      const thread = threads + "/" + root.id;
      const replies = yield* Effect.all(
        Array.map(["a", "b"], (clientId) =>
          post(thread + "/replies", { clientId, body: clientId }, owner.cookie).pipe(
            Effect.flatMap(answerOf(Comment)),
          ),
        ),
        { concurrency: 2 },
      );
      expect(replies[0]?.body.id).not.toBe(replies[1]?.body.id);
      const get = () =>
        send(thread, { cookie: owner.cookie }).pipe(Effect.flatMap(answerOf(ThreadView)));
      expect((yield* get()).body.comments).toHaveLength(3);
      const url = base + "/comments/" + root.id;
      const edit = (body: string) =>
        request(url, "PATCH", { version: 1, body }, { cookie: owner.cookie });
      const e = yield* Effect.all([edit("Edit A"), edit("Edit B")], { concurrency: 2 });
      expect(
        Array.sort(
          Array.map(e, (r) => r.status),
          Order.Number,
        ),
      ).toEqual([200, 409]);
      expect(
        (yield* send(url, { cookie: owner.cookie }).pipe(Effect.flatMap(answerOf(Comment)))).body
          .version,
      ).toBe(2);
      const replayed = (yield* start()).body;
      expect(replayed).toEqual(root);
      const agent = (yield* post(
        workspace + "/agents",
        { name: "Writer", scope: { documents: [doc.id], actions: ["read", "comment"] } },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Schema.Struct({ token: Schema.String }))))).body;
      const agentHeaders = { authorization: "Bearer " + agent.token };
      expect((yield* request(thread + "/resolve", "POST", {}, agentHeaders)).status).toBe(403);
      const own = (yield* request(
        threads,
        "POST",
        { ...payload, clientId: "agent" },
        agentHeaders,
      ).pipe(Effect.flatMap(answerOf(Comment)))).body;
      expect(
        (yield* request(threads + "/" + own.id + "/resolve", "POST", {}, agentHeaders)).status,
      ).toBe(200);
      expect(
        (yield* post(thread + "/resolve", {}, owner.cookie).pipe(
          Effect.flatMap(answerOf(ThreadView)),
        )).body.status,
      ).toBe("resolved");
      const resolved = (yield* get()).body;
      const retried = (yield* post(thread + "/resolve", {}, owner.cookie).pipe(
        Effect.flatMap(answerOf(ThreadView)),
      )).body;
      expect(retried.resolvedAt).toEqual(resolved.resolvedAt);
      expect(
        (yield* post(thread + "/reopen", {}, owner.cookie).pipe(
          Effect.flatMap(answerOf(ThreadView)),
        )).body.status,
      ).toBe("open");
      yield* post(
        base + "/revisions",
        {
          kind: "prd",
          base: doc.current.prd,
          markdown: "# Title {#prd.title}\n\nReplacement.",
          clientId: "rev",
        },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(RevisionBody)));
      expect((yield* get()).body.anchorState).toEqual({
        state: "changed",
        reason: "passage-changed",
        original: { sectionTitle: "Title", quote: "Original phrase." },
      });
      yield* Effect.promise(() =>
        env.DB.prepare(
          "update documents set visibility='public',access_epoch=access_epoch+1 where id=?",
        )
          .bind(doc.id)
          .run(),
      );
      const publicView = (yield* send(thread).pipe(Effect.flatMap(answerOf(ThreadView)))).body;
      expect(publicView.anchorState).toEqual({
        state: "changed",
        reason: "passage-changed",
        original: null,
      });
      expect(publicView.anchor.quote).toBeNull();
      const anon = yield* threadSocket(base);
      const member = yield* threadSocket(base, owner.cookie);
      yield* post(
        thread + "/replies",
        { clientId: "stream", body: "Watch this" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Comment)));
      const [publicMessage, privateMessage] = yield* Effect.all([anon.thread, member.thread], {
        concurrency: 2,
      });
      expect(publicMessage.anchor.quote).toBeNull();
      expect(publicMessage.anchorState).toMatchObject({ state: "changed", original: null });
      expect(privateMessage.anchorState).toMatchObject({
        state: "changed",
        original: { quote: "Original phrase." },
      });
      anon.socket.close(1000, "Done");
      member.socket.close(1000, "Done");
      yield* Effect.forEach([threads, base + "/state"], (path) =>
        Effect.gen(function* () {
          const response = yield* send(path);
          expect(response.status).toBe(200);
          const text = yield* Effect.promise(() => response.text());
          expect(text).toContain(root.id);
          expect(text).toContain("Watch this");
          expect(text).not.toContain("Original phrase.");
        }),
      );
    }),
);
