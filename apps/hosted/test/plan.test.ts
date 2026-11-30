import { env } from "cloudflare:workers";
import { Document, PlanRecord, RevisionBody, RoomSnapshot } from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { Effect, Schema, String } from "effect";
import { address, answerOf, migrate, post, send, signIn } from "./hosted-fixture.ts";

import { snapshot } from "./plan-fixture.ts";

it.effect(
  "uploads an immutable plan source and limits public plan reads to the public snapshot",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("plan-source"));
      const doc = yield* post(
        "/api/workspaces/" + owner.workspaceId + "/documents",
        { title: "Plan source", clientId: "create" },
        owner.cookie,
      ).pipe(
        Effect.flatMap(answerOf(Document)),
        Effect.map((r) => r.body),
      );
      const base = "/api/documents/" + doc.id;
      const original = yield* send(base + "/revisions/" + doc.current.prd, {
        cookie: owner.cookie,
      }).pipe(
        Effect.flatMap(answerOf(RevisionBody)),
        Effect.map((r) => r.body),
      );
      const manifestHash = String.repeat(64)("b");
      const data = {
        manifestHash,
        clientId: "original-upload",
        source: { prd: original.hash },
        snapshot: { ...snapshot, allocated: "never stored" },
      };
      const legacy = yield* post(
        base + "/plan",
        { snapshot, manifestHash, clientId: "legacy" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(PlanRecord)));
      expect(legacy.body.source.prdHash).toBeNull();
      const missingKey = yield* post(base + "/plan", { snapshot, manifestHash }, owner.cookie);
      expect(missingKey.ok).toBe(false);
      const first = yield* post(base + "/plan", data, owner.cookie).pipe(
        Effect.flatMap(answerOf(PlanRecord)),
      );
      expect(first.body.source).toMatchObject({
        prdRevision: original.id,
        prdHash: original.hash,
        specRevision: null,
      });
      const second = yield* post(
        base + "/revisions",
        { kind: "prd", base: original.id, markdown: "# Changed", clientId: "change" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(RevisionBody)));
      const restored = yield* post(
        base + "/restore",
        { base: second.body.id, revision: original.id, clientId: "restore" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(RevisionBody)));
      expect(restored.body.id).not.toBe(original.id);
      const reply = yield* send(base + "/plan", { cookie: owner.cookie }).pipe(
        Effect.flatMap(answerOf(Schema.Struct({ record: PlanRecord, snapshot: Schema.Json }))),
      );
      expect(reply.body.record.source.prdRevision).toBe(original.id);
      expect(reply.body.snapshot).not.toHaveProperty("allocated");
      const state = yield* send(base + "/state", { cookie: owner.cookie }).pipe(
        Effect.flatMap(answerOf(RoomSnapshot)),
      );
      expect(state.body.traceHash).toMatch(/^[a-f0-9]{64}$/u);
      const reused = yield* post(base + "/plan", data, owner.cookie).pipe(
        Effect.flatMap(answerOf(PlanRecord)),
      );
      expect(reused.body.id).toBe(first.body.id);
      const fresh = yield* post(
        base + "/plan",
        { ...data, clientId: "after-restore" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(PlanRecord)));
      expect(fresh.body.id).not.toBe(first.body.id);
      expect(fresh.body.source.prdRevision).toBe(restored.body.id);
      const delayed = yield* post(base + "/plan", data, owner.cookie).pipe(
        Effect.flatMap(answerOf(PlanRecord)),
      );
      expect(delayed.body.id).toBe(first.body.id);
      yield* Effect.promise(() =>
        env.DB.prepare(
          "update documents set visibility='public',access_epoch=access_epoch+1 where id=?",
        )
          .bind(doc.id)
          .run(),
      );
      const publicReply = yield* send(base + "/plan").pipe(
        Effect.flatMap(answerOf(Schema.Struct({ record: Schema.Json, snapshot: Schema.Json }))),
      );
      expect(publicReply.body.record).toHaveProperty("source.prdRevision", restored.body.id);
      expect(publicReply.body.record).not.toHaveProperty("uploadedBy");
      expect(publicReply.body.snapshot).not.toHaveProperty("judgments");
      expect(publicReply.body.snapshot).not.toHaveProperty("baseBranch");
    }),
);
