import { createHash } from "node:crypto";
import { expect, it } from "@effect/vitest";
import { NoteId, Sha256Hex } from "@prddd/contract";
import { restoredBlobKey } from "../src/room/backup.ts";
import { newId, randomId } from "@prddd/contract/hosted";
import { applyD1Migrations, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Array, Effect, Layer, Schema, String, Struct } from "effect";
import { HttpRouter } from "effect/http";
import { BackupRoute } from "../src/backup.ts";
import { HostedEnv } from "../src/env.ts";
import { blobKey } from "../src/blobs.ts";
import { at, origin } from "./hosted-fixture.ts";

import { withRoom } from "../src/room/rpc.ts";
import { snapshot } from "./plan-fixture.ts";
const json = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const rows = (text: string) =>
  Array.filter(
    String.split(text, "\n"),
    (s) => String.startsWith('{"type":"d1"')(s) || String.startsWith('{"type":"room"')(s),
  );
it.effect(
  "an operator can restore an R2-backed room to empty storage and re-export identical rows",
  () =>
    Effect.gen(function* () {
      const token = "operator-fixture";
      yield* Effect.promise(() => applyD1Migrations(env.DRILL_SOURCE, env.MIGRATIONS));
      yield* Effect.promise(() => applyD1Migrations(env.DRILL_TARGET, env.MIGRATIONS));
      const make = (db: D1Database, destination: boolean) =>
        HttpRouter.toWebHandler(
          BackupRoute.pipe(
            Layer.provide(
              HostedEnv.layer(
                Struct.assign(env, {
                  DB: db,
                  ROOMS: destination ? env.DRILL_ROOMS : env.ROOMS,
                  BLOBS: destination ? env.DRILL_BLOBS : env.BLOBS,
                  OPERATOR_TOKEN: token,
                }),
              ),
            ),
          ),
        );
      const source = make(env.DRILL_SOURCE, false);
      const target = make(env.DRILL_TARGET, true);
      const doc = yield* newId.document;
      const revision = yield* newId.revision;
      const workspace = randomId("ws");
      const markdown = String.repeat(525000)("a");
      const key = blobKey(doc, revision);
      const sha = createHash("sha256").update(markdown).digest("hex");
      const root = NoteId.make(randomId("n"));
      const plan = yield* newId.planRecord;
      const author = { name: "Reader", principal: { kind: "user", userId: "user" } };
      const anchor = { document: doc, on: "prd", quote: "aaa", revision, section: null };
      const approval = {
        task: "t1",
        by: author,
        at,
        inputs: { head: null, plan, prdRevision: revision, specRevision: null },
      };
      const anchorText = yield* json(anchor);
      const authorText = yield* json(author);
      const approvalText = yield* json(approval);
      const planText = yield* json({
        id: plan,
        documentId: doc,
        manifestHash: sha,
        source: { prdHash: sha, prdRevision: revision, specRevision: null },
        uploadedAt: at,
        uploadedBy: author,
      });
      const traceText = yield* json(snapshot);
      const traceHash = createHash("sha256").update(traceText).digest("hex");
      yield* Effect.promise(() =>
        env.DRILL_SOURCE.batch([
          env.DRILL_SOURCE.prepare(
            "insert into user(id,name,email,emailVerified,createdAt,updatedAt) values(?,?,?,?,?,?)",
          ).bind("user", "Reader", "reader@example.test", 1, at, at),
          env.DRILL_SOURCE.prepare(
            "insert into account(id,accountId,providerId,userId,accessToken,createdAt,updatedAt) values(?,?,?,?,?,?,?)",
          ).bind("account", "account", "provider", "user", "transient-access-for-drill", at, at),
          env.DRILL_SOURCE.prepare(
            "insert into organization(id,name,slug,createdAt) values(?,?,?,?)",
          ).bind("org", "Drill", "drill", at),
          env.DRILL_SOURCE.prepare(
            "insert into member(id,organizationId,userId,role,createdAt) values(?,?,?,?,?)",
          ).bind("member", "org", "user", "owner", at),
          env.DRILL_SOURCE.prepare("insert into usage values(?,?,?,?,?)").bind(
            workspace,
            1,
            1,
            1,
            0,
          ),
          env.DRILL_SOURCE.prepare(
            "insert into workspace_invitations values(?,?,?,?,?,?,?,?,?)",
          ).bind(
            "invite",
            workspace,
            "other@example.test",
            "member",
            "user",
            "transient-invitation-for-drill",
            at,
            "pending",
            null,
          ),

          env.DRILL_SOURCE.prepare("insert into workspaces values (?,?,?,?,?)").bind(
            workspace,
            "org",
            "team",
            "Team",
            at,
          ),
          env.DRILL_SOURCE.prepare("insert into documents values(?,?,?,?,?,?,?,?,?,?,?)").bind(
            doc,
            workspace,
            "Launch",
            "private",
            "edit",
            revision,
            null,
            0,
            "user",
            at,
            at,
          ),
          env.DRILL_SOURCE.prepare(
            "insert into document_grants(document_id,user_id,access,granted_by,at) values(?,?,?,?,?)",
          ).bind(doc, "guest", "comment", "user", at),
        ]),
      );
      yield* Effect.promise(() => env.BLOBS.put(key, markdown));
      yield* Effect.promise(() =>
        runInDurableObject(env.ROOMS.getByName(doc), (_room, ctx) => {
          ctx.storage.sql.exec(
            "insert into revisions values(?,?,?,?,?,?,?,?,?,?,?,?)",
            revision,
            "prd",
            1,
            null,
            doc,
            authorText,
            at,
            sha,
            null,
            null,
            key,
            markdown.length,
          );
          ctx.storage.sql.exec("insert into current values('prd',?)", revision);
          ctx.storage.sql.exec(
            "insert into threads values(?,?,?,?,?,?)",
            root,
            anchorText,
            "resolved",
            authorText,
            at,
            at,
          );
          ctx.storage.sql.exec(
            "insert into comments values(?,?,?,?,?,?,?)",
            root,
            root,
            authorText,
            "Review this passage.",
            at,
            null,
            1,
          );
          ctx.storage.sql.exec(
            "insert into plan_records values(?,?,?,?)",
            1,
            plan,
            planText,
            traceHash,
          );
          ctx.storage.sql.exec("insert into plan_snapshots values(?,?,?)", traceHash, 0, traceText);
          ctx.storage.sql.exec("insert into gate_approvals values(?,?)", 1, approvalText);
        }),
      );
      const request = (route: string, body?: string, credential = token) =>
        new Request(origin + "/api/admin/" + route, {
          method: body === undefined ? "GET" : "POST",
          body: body ?? null,
          headers: { authorization: "Bearer " + credential },
        });
      const backup = yield* Effect.promise(() => source.handler(request("backup")));
      expect(backup.status).toBe(200);
      const bytes = yield* Effect.promise(() => backup.text());
      expect(bytes).not.toContain("transient-access-for-drill");
      expect(bytes).not.toContain("transient-invitation-for-drill");
      const restore = (archive: string) =>
        Effect.promise(() => target.handler(request("restore", archive)));
      const wrong = yield* Effect.promise(() => target.handler(request("restore", bytes, "wrong")));
      expect(wrong.status).toBe(404);
      expect((yield* restore(String.replace("Launch", "Changed")(bytes))).status).toBe(400);
      const empty = yield* Effect.promise(() =>
        env.DRILL_TARGET.prepare("select id from workspaces limit 1").first(),
      );
      const missingBlob = yield* Effect.promise(() =>
        env.DRILL_BLOBS.head(restoredBlobKey(doc, revision, Sha256Hex.make(sha))),
      );
      expect(empty).toBeNull();
      expect(missingBlob).toBeNull();
      const restored = yield* restore(bytes);
      expect(restored.status).toBe(200);
      const receipt = yield* Effect.promise(() => restored.json());
      expect(receipt).toMatchObject({ d1: 9, room: 7 });
      expect((yield* restore(bytes)).status).toBe(409);
      expect(
        (yield* Effect.promise(() =>
          env.DRILL_BLOBS.head(restoredBlobKey(doc, revision, Sha256Hex.make(sha))),
        ))?.size,
      ).toBe(markdown.length);
      const targetRoom = env.DRILL_ROOMS.getByName(doc);
      const restoredThread = yield* withRoom(targetRoom, (c) =>
        c.discussionThread({ root, history: true }),
      );
      expect(restoredThread.anchor).toEqual(anchor);
      expect(restoredThread.comments[0]?.body).toBe("Review this passage.");
      const restoredPlan = yield* withRoom(targetRoom, (c) => c.readPlan());
      expect(restoredPlan.record.id).toBe(plan);
      const restoredApproval = yield* Effect.promise(() =>
        runInDurableObject(
          targetRoom,
          (_r, ctx) =>
            ctx.storage.sql
              .exec<{ approval: string }>("select approval from gate_approvals where seq=1")
              .one().approval,
        ),
      );
      expect(restoredApproval).toBe(approvalText);
      const seats = yield* Effect.promise(() =>
        env.DRILL_TARGET.prepare("select members from usage where workspace_id=?")
          .bind(workspace)
          .first<number>("members"),
      );
      expect(seats).toBe(1);
      const accessState = (db: D1Database) =>
        Effect.promise(() =>
          db.batch([
            db
              .prepare(
                "select user_id,access from document_grants where document_id=? order by user_id",
              )
              .bind(doc),
            db.prepare("select access_epoch from documents where id=?").bind(doc),
            db
              .prepare(
                "select id,epoch,principals,attempts from pending_revocations where json_extract(document_ids,'$[0]')=? order by id",
              )
              .bind(doc),
          ]),
        ).pipe(Effect.map((results) => Array.map(results, (row) => row.results)));
      const originalAccess = yield* accessState(env.DRILL_SOURCE);
      const restoredAccess = yield* accessState(env.DRILL_TARGET);
      expect(originalAccess[0]).toEqual([{ user_id: "guest", access: "comment" }]);
      expect(originalAccess[1]).toEqual([{ access_epoch: 1 }]);
      expect(originalAccess[2]).toHaveLength(1);
      expect(restoredAccess).toEqual(originalAccess);
      const again = yield* Effect.promise(() =>
        target.handler(request("backup")).then((r) => r.text()),
      );
      expect(rows(again)).toEqual(rows(bytes));
    }),
  30000,
);
