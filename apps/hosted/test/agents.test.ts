import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import type { PrdRoom } from "../src/room/room.ts";
import { Agent, Document } from "@prddd/contract/hosted";
import { it, expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  address,
  answerOf,
  at,
  migrate,
  origin,
  post,
  send,
  signIn,
  web,
} from "./hosted-fixture.ts";

const created = Schema.Struct({ agent: Agent, token: Schema.String });
const sendEvents = (id: string, credential: string, actor: string, usage = false) =>
  Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    events: [
      {
        id: usage
          ? "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
          : "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        event: usage
          ? {
              kind: "usage",
              taskId: "t1",
              ts: at,
              session: "s_abcdef",
              purpose: "review",
              model: "test",
              reasoning: "low",
              route: "api",
              actor,
              harness: { name: "worker", version: "1" },
              usage: { input: 2, output: 1, cachedInput: null, cacheWrite: null, reasoning: null },
              cost: 0.01,
              account: "private account marker",
              allocated: 55,
            }
          : { taskId: "t1", ts: at, status: "running", actor },
      },
    ],
  }).pipe(
    Effect.flatMap((body) =>
      Effect.promise(() =>
        web.handler(
          new Request(origin + "/api/documents/" + id + "/events", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: "Bearer " + credential },
            body,
          }),
        ),
      ),
    ),
  );
it.effect(
  "an agent posts deduplicated progress within its delegated scope and ceases to authenticate after revocation",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("agent-owner"));
      const base = "/api/workspaces/" + owner.workspaceId;
      const create = (title: string) =>
        post(base + "/documents", { title, clientId: title }, owner.cookie).pipe(
          Effect.flatMap(answerOf(Document)),
          Effect.map((r) => r.body),
        );
      const doc = yield* create("Allowed");
      const other = yield* create("Other");
      const make = (actions: readonly string[]) =>
        post(
          base + "/agents",
          { name: "Builder", scope: { actions, documents: [doc.id] } },
          owner.cookie,
        ).pipe(
          Effect.flatMap(answerOf(created)),
          Effect.map((r) => r.body),
        );
      const agent = yield* make(["read", "progress"]);
      expect(agent.token).toMatch(/^cagt_[a-z0-9]{12}_[A-Za-z0-9_-]{43}$/u);
      const list = yield* send(base + "/agents", { cookie: owner.cookie });
      const listed = yield* Effect.promise(() => list.text());
      expect(list.status).toBe(200);
      expect(listed).toContain(agent.agent.id);
      expect(listed).not.toContain(agent.token);
      const forged = yield* sendEvents(doc.id, agent.token, "human:someone");
      expect(forged.status).toBe(403);
      const progress = yield* sendEvents(doc.id, agent.token, "orchestrator").pipe(
        Effect.flatMap(answerOf(Schema.Struct({ stored: Schema.Int }))),
      );
      expect(progress.body.stored).toBe(1);
      const replay = yield* sendEvents(doc.id, agent.token, "orchestrator").pipe(
        Effect.flatMap(answerOf(Schema.Struct({ stored: Schema.Int }))),
      );
      expect(replay.body.stored).toBe(0);
      const actors = yield* Effect.promise(() =>
        runInDurableObject(env.ROOMS.getByName(doc.id), (_room: PrdRoom, state) =>
          state.storage.sql.exec<{ actor: string }>("select actor from events").toArray(),
        ),
      );
      expect(actors).toEqual([{ actor: "agent:" + agent.agent.id }]);
      const forgedUsage = yield* sendEvents(doc.id, agent.token, "human:wrong", true);
      expect(forgedUsage.status).toBe(403);
      const attributed = yield* sendEvents(doc.id, agent.token, "orchestrator", true);
      expect(attributed.status).toBe(200);
      const usageRow = yield* Effect.promise(() =>
        runInDurableObject(env.ROOMS.getByName(doc.id), (_room, ctx) =>
          ctx.storage.sql
            .exec<{ actor: string; body: string }>(
              "select actor,body from events where json_extract(body,'$.kind')='usage'",
            )
            .one(),
        ),
      );
      expect(usageRow.actor).toBe("agent:" + agent.agent.id);
      const persisted = yield* Schema.decodeEffect(
        Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
      )(usageRow.body);
      expect(persisted).toMatchObject({ actor: usageRow.actor, cost: 0.01 });
      expect(persisted).not.toHaveProperty("account");
      expect(persisted).not.toHaveProperty("allocated");
      const outside = yield* sendEvents(other.id, agent.token, "orchestrator");
      expect(outside.status).toBe(404);
      const viewer = yield* make(["read"]);
      const denied = yield* sendEvents(doc.id, viewer.token, "orchestrator");
      expect(denied.status).toBe(403);
      const revoke = Effect.promise(() =>
        web.handler(
          new Request(origin + base + "/agents/" + agent.agent.id, {
            method: "DELETE",
            headers: { origin, cookie: owner.cookie },
          }),
        ),
      );
      expect((yield* revoke).ok).toBe(true);
      const epoch = Effect.promise(() =>
        env.DB.prepare("select access_epoch from documents where id=?")
          .bind(doc.id)
          .first<number>("access_epoch"),
      );
      const afterRevoke = yield* epoch;
      expect((yield* revoke).ok).toBe(true);
      const afterReplay = yield* epoch;
      expect(afterReplay).toBe(afterRevoke);
      const unknown = yield* sendEvents(doc.id, agent.token, "orchestrator");
      expect(unknown.status).toBe(401);
    }),
);
