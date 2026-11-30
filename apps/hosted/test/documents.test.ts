import { env } from "cloudflare:workers";
import {
  Document,
  DocumentId,
  DocumentView,
  LimitReached,
  RevisionBody,
  Revision,
  randomId,
} from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { Array, Deferred, Effect, Schema, String, Struct } from "effect";
import { withRoom } from "../src/room/rpc.ts";
import {
  address,
  answerOf,
  migrate,
  origin,
  post,
  send,
  signIn,
  web,
  webWith,
} from "./hosted-fixture.ts";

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

it.effect("two documents that both have prd.goal keep their own sections", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("same-section"));
    const path = `/api/workspaces/${owner.workspaceId}/documents`;
    const sources = [
      { clientId: "launch", markdown: "# Goal {#prd.goal}\n\nShip the launch.\n" },
      {
        clientId: "billing",
        markdown: "# Goal {#prd.goal}\n\nCharge for plans.\n",
        title: "Billing",
      },
    ];
    const kept = yield* Effect.forEach(sources, (input) =>
      post(path, input, owner.cookie).pipe(
        Effect.flatMap(answerOf(Document)),
        Effect.flatMap(({ body }) => send("/api/documents/" + body.id, { cookie: owner.cookie })),
        Effect.flatMap(answerOf(DocumentView)),
        Effect.map(({ body }) => body.markdown),
      ),
    );
    expect(kept).toEqual(Array.map(sources, ({ markdown }) => markdown));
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

/** `body` as a `Request` the Worker takes, for a handler a test built itself. */
const creation = (workspace: string, cookie: string, body: string) =>
  new Request(`${origin}/api/workspaces/${workspace}/documents`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body,
  });
const statusOf = (response: Response) => response.status;
const usageOf = (workspace: string) =>
  Effect.promise(() =>
    env.DB.prepare("select prds,private_prds as private from usage where workspace_id=?")
      .bind(workspace)
      .first(),
  );
const documentsIn = (workspace: string) =>
  Effect.promise(() =>
    env.DB.prepare("select id from documents where workspace_id=?").bind(workspace).all(),
  ).pipe(Effect.map((rows) => Array.length(rows.results)));

it.effect(
  "concurrent creates at the free plan's three PRDs make three, refuse the rest and save no other room",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("concurrent-creates"));
      const responses = yield* Effect.all(
        Array.makeBy(6, (n) =>
          post(
            `/api/workspaces/${owner.workspaceId}/documents`,
            { clientId: "many-" + n, markdown: "# Many " + n },
            owner.cookie,
          ),
        ),
        { concurrency: "unbounded" },
      );
      const statuses = Array.map(responses, statusOf);
      expect(Array.length(Array.filter(statuses, (s) => s === 201))).toBe(3);
      const refused = yield* Effect.forEach(
        Array.filter(responses, (r) => r.status !== 201),
        answerOf(LimitReached),
      );
      expect(Array.map(refused, (r) => r.body.dimension)).toEqual(["prds", "prds", "prds"]);
      const usage = yield* usageOf(owner.workspaceId);
      const published = yield* documentsIn(owner.workspaceId);
      expect([usage, published]).toEqual([{ prds: 3, private: 3 }, 3]);
      // A refused creation was refused before its room saved anything.
      const unpublished = yield* Effect.promise(() =>
        env.DB.prepare(
          "select document_id as id from document_creations c where workspace_id=? and not exists(select 1 from documents d where d.id=c.document_id)",
        )
          .bind(owner.workspaceId)
          .all<{ id: DocumentId }>(),
      );
      const heads = yield* Effect.forEach(unpublished.results, ({ id }) =>
        withRoom(env.ROOMS.getByName(id), (room) => room.documentHeads()),
      );
      expect(Array.flatMap(heads, (h) => h.revisions)).toEqual([]);
    }),
);

it.effect(
  "a person removed while their PRD's room saves gets 404, and nothing is published or counted",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("removed-owner"));
      const member = yield* signIn(address("removed-member"));
      yield* Effect.promise(() =>
        env.DB.prepare(
          "insert into member(id,userId,organizationId,role,createdAt) select ?,?,organization_id,'member',0 from workspaces where id=?",
        )
          .bind(randomId("mem"), member.userId, owner.workspaceId)
          .run(),
      );
      const removing = webWith((stub, input, init) =>
        env.DB.prepare("delete from member where userId=?")
          .bind(member.userId)
          .run()
          .then(() => stub.fetch(input, init)),
      );
      const response = yield* Effect.promise(() =>
        removing.handler(
          creation(
            owner.workspaceId,
            member.cookie,
            '{"clientId":"removed","markdown":"# Removed"}',
          ),
        ),
      );
      expect(response.status).toBe(404);
      const usage = yield* usageOf(owner.workspaceId);
      const published = yield* documentsIn(owner.workspaceId);
      expect([usage, published]).toEqual([{ prds: 0, private: 0 }, 0]);
    }),
);

it.effect("a creation whose lease ran out cannot take the slot of one saving under its lease", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("expired-lease"));
    // Two PRDs already count against the free plan's three.
    yield* Effect.promise(() =>
      env.DB.prepare("update usage set prds=2,private_prds=2 where workspace_id=?")
        .bind(owner.workspaceId)
        .run(),
    );
    const request = (clientId: string) =>
      creation(
        owner.workspaceId,
        owner.cookie,
        `{"clientId":"${clientId}","markdown":"# ${clientId}"}`,
      );
    const saved = yield* Deferred.make<void>();
    const stalledFinished = yield* Deferred.make<void>();
    const leased = yield* Deferred.make<Response>();
    const racing = webWith((stub, input, init) =>
      new Request(input, init).text().then((body) => {
        if (String.includes('"clientId":"stalled"')(body))
          // The stalled creation outlives its lease; another one leases the slot and saves meanwhile.
          return env.DB.prepare(
            "update document_creations set reserved_until=0 where client_id='stalled'",
          )
            .run()
            .then(() => stub.fetch(input, init))
            .then((answer) => {
              Effect.runFork(
                Deferred.complete(
                  leased,
                  Effect.promise(() => racing.handler(request("leased"))),
                ),
              );
              return Effect.runPromise(Deferred.await(saved)).then(() => answer);
            });
        if (String.includes('"clientId":"leased"')(body))
          return stub.fetch(input, init).then((answer) => {
            Deferred.doneUnsafe(saved, Effect.void);
            return Effect.runPromise(Deferred.await(stalledFinished)).then(() => answer);
          });
        return stub.fetch(input, init);
      }),
    );
    const stalled = yield* Effect.promise(() => racing.handler(request("stalled")));
    yield* Deferred.succeed(stalledFinished, undefined);
    const second = yield* Deferred.await(leased);
    expect([stalled.status, second.status]).toEqual([403, 201]);
    const refusal = yield* answerOf(LimitReached)(stalled);
    expect(refusal.body.dimension).toBe("prds");
    const usage = yield* usageOf(owner.workspaceId);
    expect(usage).toEqual({ prds: 3, private: 3 });
  }),
);
