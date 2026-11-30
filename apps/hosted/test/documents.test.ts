import { env } from "cloudflare:workers";
import {
  Document,
  DocumentView,
  LimitReached,
  RevisionBody,
  Revision,
} from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { Array, Effect, Schema, Struct } from "effect";
import { address, answerOf, migrate, origin, post, send, signIn, web } from "./hosted-fixture.ts";

it.effect(
  "imports, finds, renames and exports independent workspace PRDs through the directory",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("directory"));
      const stranger = yield* signIn(address("visitor"));
      const path = `/api/workspaces/${owner.workspaceId}/documents`;
      const input = { markdown: "# Roadmap {#prd.goal}\n\nFirst body.\n", clientId: "first" };
      const create = () => post(path, input, owner.cookie).pipe(Effect.flatMap(answerOf(Document)));
      const [a, b] = yield* Effect.all([create(), create()], { concurrency: 2 });
      expect(a.status).toBe(201);
      expect(b.body.id).toBe(a.body.id);
      expect(a.body).toMatchObject({
        title: "Roadmap",
        memberAccess: "edit",
        visibility: "private",
      });
      const base = "/api/documents/" + a.body.id;
      const view = yield* send(base, { cookie: owner.cookie }).pipe(
        Effect.flatMap(answerOf(DocumentView)),
      );
      expect(view.body).toMatchObject({
        markdown: input.markdown,
        hasPlan: false,
        access: "manage",
      });
      const second = yield* post(
        path,
        { markdown: "Another\n=======\n", clientId: "second" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Document)));
      expect(second.body.title).toBe("Another");
      const firstEdit = yield* post(
        "/api/documents/" + second.body.id + "/revisions",
        { kind: "prd", base: second.body.current.prd, clientId: "second", markdown: "# Changed" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(RevisionBody)));
      expect(firstEdit.body.number).toBe(2);
      expect(second.body.current.prd).not.toBe(a.body.current.prd);
      const updated = yield* Effect.promise(() =>
        web.handler(
          new Request(origin + base, {
            method: "PATCH",
            headers: { origin, cookie: owner.cookie, "content-type": "application/json" },
            body: '{"title":"Launch Plan"}',
          }),
        ),
      ).pipe(Effect.flatMap(answerOf(Document)));
      expect(updated.body.current.prd).toBe(a.body.current.prd);
      const found = yield* send(path + "?q=LAUNCH", { cookie: owner.cookie }).pipe(
        Effect.flatMap(answerOf(Schema.Array(Document))),
      );
      expect(Array.map(found.body, (r) => r.title)).toEqual(["Launch Plan"]);
      const history = yield* send(base + "/revisions?kind=prd", { cookie: owner.cookie }).pipe(
        Effect.flatMap(answerOf(Schema.Array(Revision))),
      );
      expect(history.body).toHaveLength(1);
      const file = yield* send(base + "/export?kind=prd", { cookie: owner.cookie });
      expect(file.headers.get("content-disposition")).toBe('attachment; filename="launch-plan.md"');
      expect(file.headers.get("content-type")).toContain("text/markdown");
      const content = yield* Effect.promise(() => file.text());
      expect(content).toBe(input.markdown);
      const denied = yield* send(base, { cookie: stranger.cookie });
      const missing = yield* send("/api/documents/doc_000000000000", { cookie: stranger.cookie });
      expect(denied.status).toBe(404);
      const [hidden, unknown] = yield* Effect.all([
        Effect.promise(() => denied.text()),
        Effect.promise(() => missing.text()),
      ]);
      expect(hidden).toBe(unknown);
      yield* Effect.promise(() =>
        env.DB.prepare("update documents set visibility='public' where id=?").bind(a.body.id).run(),
      );
      const publicExport = yield* send(base + "/export");
      expect(publicExport.status).toBe(200);
      const historyExport = yield* send(base + "/export?revision=" + a.body.current.prd);
      expect(historyExport.status).toBe(404);
      const bare = yield* post(path, { clientId: "bare" }, owner.cookie).pipe(
        Effect.flatMap(answerOf(Document)),
      );
      expect(bare.body.title).toBe("Untitled PRD");
      const over = yield* post(path, { clientId: "over" }, owner.cookie).pipe(
        Effect.flatMap(answerOf(LimitReached)),
      );
      expect(over.body.used).toBe(3);
    }),
);

it.effect(
  "a failed publication holds no quota and retries cannot change the original title or body",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("interrupted-import"));
      const path = `/api/workspaces/${owner.workspaceId}/documents`;
      const input = { clientId: "recover", title: "Original", markdown: "# Original" };
      yield* Effect.promise(() =>
        env.DB.exec(
          "CREATE TRIGGER refuse_document BEFORE INSERT ON documents BEGIN SELECT RAISE(ABORT,'temporarily unavailable'); END",
        ),
      );
      const failed = yield* post(path, input, owner.cookie);
      expect(failed.status).toBeGreaterThanOrEqual(500);
      yield* Effect.promise(() => env.DB.exec("DROP TRIGGER refuse_document"));
      const usage = () =>
        env.DB.prepare("select prds from usage where workspace_id=?")
          .bind(owner.workspaceId)
          .first<number>("prds");
      const before = yield* Effect.promise(usage);
      expect(before).toBe(0);
      const divergent = yield* post(
        path,
        Struct.assign(input, { title: "Replacement" }),
        owner.cookie,
      );
      expect(divergent.status).toBe(400);
      const recovered = yield* post(path, input, owner.cookie).pipe(
        Effect.flatMap(answerOf(Document)),
      );
      expect(recovered.body.title).toBe("Original");
      const after = yield* Effect.promise(usage);
      expect(after).toBe(1);
    }),
);
