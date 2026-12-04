import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import type { PrdRoom } from "../src/room/room.ts";
import { Agent, Document, MyWorkspace } from "@prddd/contract/hosted";
import { it, expect } from "@effect/vitest";
import { Array, Effect, Ref, Schema, String } from "effect";
import {
  addDocument,
  address,
  answerOf,
  at,
  migrate,
  origin,
  outbox,
  post,
  send,
  signIn,
  web,
} from "./hosted-fixture.ts";

const created = Schema.Struct({ agent: Agent, token: Schema.String });
const sendEvents = (
  id: string,
  credential: string,
  actor: string,
  usage = false,
  status = "running",
) =>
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
          : { taskId: "t1", ts: at, status, actor },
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
      // Only Git lands a task: a progress event that reports landed is refused like any bad body.
      const landed = yield* sendEvents(doc.id, agent.token, "orchestrator", false, "landed");
      expect(landed.status).toBe(400);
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

it.effect("an agent whose person is removed from the workspace no longer authenticates", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("agent-team-owner"));
    const email = address("agent-team-member");
    const member = yield* signIn(email);
    const team = yield* post("/api/workspaces", { name: "Agent team" }, owner.cookie).pipe(
      Effect.flatMap(answerOf(MyWorkspace)),
      Effect.map((r) => r.body),
    );
    const base = "/api/workspaces/" + team.id;
    const doc = yield* post(
      base + "/documents",
      { title: "Team", clientId: "team" },
      owner.cookie,
    ).pipe(
      Effect.flatMap(answerOf(Document)),
      Effect.map((r) => r.body),
    );
    const invited = yield* post(base + "/invitations", { email, role: "member" }, owner.cookie);
    expect(invited.ok).toBe(true);
    const sent = yield* Ref.get(outbox);
    const mail = yield* Effect.fromOption(Array.last(sent));
    const link = yield* Effect.fromOption(String.match(/\/invite\/([a-zA-Z0-9_-]+)/u)(mail.text));
    const secret = yield* Effect.fromOption(Array.get(link, 1));
    const joined = yield* post("/api/invitations/" + secret + "/accept", {}, member.cookie);
    expect(joined.ok).toBe(true);
    const agent = yield* post(
      base + "/agents",
      { name: "Builder", scope: { actions: ["read", "progress"], documents: [doc.id] } },
      member.cookie,
    ).pipe(
      Effect.flatMap(answerOf(created)),
      Effect.map((r) => r.body),
    );
    const before = yield* sendEvents(doc.id, agent.token, "orchestrator");
    expect(before.status).toBe(200);
    const removed = yield* Effect.promise(() =>
      web.handler(
        new Request(origin + base + "/members/" + member.userId, {
          method: "DELETE",
          headers: { origin, cookie: owner.cookie },
        }),
      ),
    );
    expect(removed.ok).toBe(true);
    const after = yield* sendEvents(doc.id, agent.token, "orchestrator");
    expect(after.status).toBe(401);
  }),
);

it.effect("an agent's scope names at most 100 documents", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("agent-wide-owner"));
    const documents = yield* Effect.forEach(Array.range(1, 101), () =>
      addDocument(owner.workspaceId, owner.userId),
    );
    const refused = yield* post(
      "/api/workspaces/" + owner.workspaceId + "/agents",
      { name: "Wide", scope: { actions: ["read"], documents } },
      owner.cookie,
    );
    expect(refused.status).toBe(400);
  }),
);
