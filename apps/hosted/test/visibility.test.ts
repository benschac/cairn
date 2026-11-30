import { backfillPublicSearch, indexBody } from "../src/d1/search.ts";
import { env } from "cloudflare:workers";
import { Comment, Document, RevisionBody, randomId } from "@prddd/contract/hosted";
import { it, expect } from "@effect/vitest";
import { Array, Deferred, Effect, Option, Schema, String, Struct } from "effect";
import {
  bindings,
  address,
  answerOf,
  migrate,
  origin,
  post,
  send,
  signIn,
  web,
  webOver,
  webWith,
} from "./hosted-fixture.ts";

const change = (id: string, cookie: string, payload: unknown, handler = web.handler) =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(payload).pipe(
    Effect.orDie,
    Effect.flatMap((body) =>
      Effect.promise(() =>
        handler(
          new Request(origin + `/api/documents/${id}/visibility`, {
            method: "PATCH",
            headers: { origin, cookie, "content-type": "application/json" },
            body,
          }),
        ),
      ),
    ),
  );
const bodyOf = (response: Response) => Effect.promise(() => response.text());
/** A thread on the whole current PRD of `id`, started by the holder of `cookie`. */
const startThread = (id: string, revision: string, body: string, cookie: string) =>
  post(
    `/api/documents/${id}/threads`,
    {
      anchor: { document: id, on: "prd", revision, section: null, quote: null },
      body,
      clientId: "thread-" + body,
    },
    cookie,
  ).pipe(Effect.flatMap(answerOf(Comment)));

it.effect(
  "public pages expose approved content and disappear from every discovery surface when private",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("publisher"));
      const doc = yield* post(
        `/api/workspaces/${owner.workspaceId}/documents`,
        {
          clientId: "publish",
          title: "Roadmap",
          markdown:
            "# Roadmap\n\nMilestone Kestrel.\n\n```text\nprivateexample\n```\n<!-- secretcomment -->",
        },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Document)));
      const base = `/api/documents/${doc.body.id}`;
      const url = `/w/${owner.workspaceId}/d/${doc.body.id}-roadmap`;
      const unavailable = yield* send(url);
      expect(unavailable.status).toBe(404);
      const privateHtml = yield* bodyOf(unavailable);
      expect(privateHtml).toContain("noindex");
      expect(privateHtml).not.toContain("Kestrel");
      const ownerHtml = yield* send(url, { cookie: owner.cookie }).pipe(Effect.flatMap(bodyOf));
      expect(ownerHtml).toContain("noindex");
      expect(ownerHtml).not.toContain("Kestrel");
      const thread = yield* startThread(doc.body.id, doc.body.current.prd, "Heron", owner.cookie);
      expect(thread.status).toBe(200);
      const nope = yield* change(doc.body.id, owner.cookie, { visibility: "public" });
      expect(nope.status).toBe(400);
      const published = yield* change(doc.body.id, owner.cookie, {
        visibility: "public",
        acknowledged: true,
      });
      expect(published.status).toBe(204);
      const rendered = yield* send(url).pipe(Effect.flatMap(bodyOf));
      expect(rendered).toContain("<article");
      expect(rendered).toContain("public-prd-reader");
      expect(rendered).toContain("Milestone Kestrel.");
      expect(rendered).toContain("Heron");
      expect(rendered).toContain('property="og:title" content="Roadmap"');
      expect(rendered).toContain('rel="canonical"');
      expect(rendered).toContain("/assets/app.js");
      // Model a public document that existed before the FTS migration.
      yield* Effect.promise(() =>
        env.DB.batch([
          env.DB.prepare("update public_search set body='' where document_id=?").bind(doc.body.id),
          env.DB.prepare("insert into public_search_backfill(document_id) values(?)").bind(
            doc.body.id,
          ),
        ]),
      );
      yield* backfillPublicSearch.pipe(Effect.provide(bindings));
      const found = yield* send("/api/public/documents?q=kestrel").pipe(Effect.flatMap(bodyOf));
      expect(found).toContain("Roadmap");
      yield* Effect.forEach(["secretcomment", "privateexample"], (token) =>
        Effect.gen(function* () {
          const hidden = yield* send("/api/public/documents?q=" + token).pipe(
            Effect.flatMap(bodyOf),
          );
          expect(hidden).not.toContain("Roadmap");
        }),
      );
      const history = yield* send(base + "/revisions/" + doc.body.current.prd);
      expect(history.status).toBe(404);
      const edit = yield* post(
        base + "/revisions",
        {
          kind: "prd",
          clientId: "edit",
          base: doc.body.current.prd,
          markdown: "# Roadmap\n\nIbis",
        },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(RevisionBody)));
      expect(edit.status).toBe(201);
      const indexed = yield* send("/api/public/documents?q=ibis").pipe(Effect.flatMap(bodyOf));
      expect(indexed).toContain("Roadmap");
      yield* Effect.forEach(["/explore", "/sitemap.xml"], (route) =>
        Effect.gen(function* () {
          const surface = yield* send(route).pipe(Effect.flatMap(bodyOf));
          expect(surface).toContain(url);
        }),
      );
      const upgraded = yield* send(base + "/live", { upgrade: "websocket" });
      expect(upgraded.status).toBe(101);
      const socket = yield* Effect.fromOption(Option.fromNullOr(upgraded.webSocket));
      const closed = yield* Deferred.make<number>();
      socket.addEventListener("close", ({ code }) => {
        Deferred.doneUnsafe(closed, Effect.succeed(code));
      });
      socket.accept();
      const privateAgain = yield* change(doc.body.id, owner.cookie, { visibility: "private" });
      expect(privateAgain.status).toBe(204);
      const code = yield* Deferred.await(closed).pipe(Effect.timeout("5 seconds"));
      expect(code).toBe(4410);
      yield* Effect.forEach(
        [url, "/explore", "/api/public/documents?q=ibis", "/sitemap.xml"],
        (route) =>
          Effect.gen(function* () {
            const redacted = yield* send(route).pipe(Effect.flatMap(bodyOf));
            expect(redacted).not.toContain("Roadmap");
            expect(redacted).not.toContain(doc.body.id);
          }),
      );
      const usage = yield* Effect.promise(() =>
        env.DB.prepare(
          "select private_prds as private,public_prds as public from usage where workspace_id=?",
        )
          .bind(owner.workspaceId)
          .first(),
      );
      expect(usage).toEqual({ private: 1, public: 0 });
    }),
);

it.effect(
  "a signed-out page cannot return a revision written after its public authorization was revoked",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("revoked-preview"));
      const created = yield* post(
        `/api/workspaces/${owner.workspaceId}/documents`,
        { clientId: "race", title: "Visible" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Document)));
      const id = created.body.id;
      yield* change(id, owner.cookie, { visibility: "public", acknowledged: true });
      let flipped = false;
      const racing = webWith((stub, input, init) => {
        if (flipped) return stub.fetch(input, init);
        flipped = true;
        return Effect.runPromise(
          Effect.gen(function* () {
            yield* change(id, owner.cookie, { visibility: "private" });
            yield* post(
              `/api/documents/${id}/revisions`,
              {
                kind: "prd",
                base: created.body.current.prd,
                markdown: "# Never publish this",
                clientId: "private-edit",
              },
              owner.cookie,
            );
          }),
        ).then(() => stub.fetch(input, init));
      });
      const response = yield* Effect.promise(() =>
        racing.handler(new Request(`${origin}/w/${owner.workspaceId}/d/${id}`)),
      );
      expect(response.status).toBe(404);
      const text = yield* bodyOf(response);
      expect(text).not.toContain("Never publish");
    }),
);

it.effect("publishes the authoritative head and searches terms across D1-safe index chunks", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("fresh-head"));
    const doc = (yield* post(
      "/api/workspaces/" + owner.workspaceId + "/documents",
      { title: "Fresh source", markdown: "# Old\n\nretiredphrase", clientId: "new" },
      owner.cookie,
    ).pipe(Effect.flatMap(answerOf(Document)))).body;
    const revision = (yield* post(
      "/api/documents/" + doc.id + "/revisions",
      {
        kind: "prd",
        base: doc.current.prd,
        markdown: "# Fresh\n\nreplacementphrase",
        clientId: "new-head",
      },
      owner.cookie,
    ).pipe(Effect.flatMap(answerOf(RevisionBody)))).body;
    // Simulate an interrupted D1 mirror delivery after the private room revision already committed.
    yield* Effect.promise(() =>
      env.DB.prepare("update documents set current_prd=? where id=?")
        .bind(doc.current.prd, doc.id)
        .run(),
    );
    const published = yield* change(doc.id, owner.cookie, {
      visibility: "public",
      acknowledged: true,
    });
    expect(published.status).toBe(204);
    const oldHits = yield* search("retiredphrase");
    expect(oldHits).not.toContain(doc.id);
    const freshHits = yield* search("replacementphrase");
    expect(freshHits).toContain(doc.id);
    const long = "firsttoken " + String.repeat(850000)("字") + " lasttoken";
    yield* Effect.promise(() => env.DB.batch(indexBody(env.DB, doc.id, revision.id, long)));
    const stats = yield* Effect.promise(() =>
      env.DB.prepare(
        "select max(length(cast(body as blob))) as bytes,count(*) as chunks from public_search where document_id=?",
      )
        .bind(doc.id)
        .first<{ bytes: number; chunks: number }>(),
    );
    expect(stats?.chunks).toBeGreaterThan(1);
    expect(stats?.bytes).toBeLessThan(2 * 1024 * 1024);
    const crossChunk = yield* search("firsttoken%20lasttoken");
    expect(crossChunk).toContain(doc.id);
  }),
);

it.effect(
  "no route of a private document answers a signed-out request with its title, text or comments",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("private-routes"));
      const doc = (yield* post(
        `/api/workspaces/${owner.workspaceId}/documents`,
        { clientId: "private-routes", title: "Osprey", markdown: "# Osprey\n\nQuillwort marsh." },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Document)))).body;
      const note = (yield* startThread(doc.id, doc.current.prd, "Bittern", owner.cookie)).body;
      const base = `/api/documents/${doc.id}`;
      const page = `/w/${owner.workspaceId}/d/${doc.id}`;
      const routes = [
        base,
        base + "/state",
        base + "/export",
        base + "/revisions?kind=prd",
        base + "/revisions/" + doc.current.prd,
        base + "/threads",
        base + "/threads/" + note.id,
        base + "/comments/" + note.id,
        base + "/links",
        base + "/backlinks",
        base + "/access",
        page,
        page + "-osprey/sections",
      ];
      yield* Effect.forEach(routes, (route) =>
        Effect.gen(function* () {
          const owned = yield* send(route, { cookie: owner.cookie });
          expect({ route, ok: owned.ok }).toEqual({ route, ok: true });
          const anonymous = yield* send(route);
          const text = yield* bodyOf(anonymous);
          expect({ route, refused: Array.contains([401, 404], anonymous.status) }).toEqual({
            route,
            refused: true,
          });
          expect(text).not.toContain("Osprey");
          expect(text).not.toContain("Quillwort");
          expect(text).not.toContain("Bittern");
        }),
      );
      const live = yield* send(base + "/live", { upgrade: "websocket" });
      expect(live.status).toBe(404);
    }),
);

const search = (q: string) => send("/api/public/documents?q=" + q).pipe(Effect.flatMap(bodyOf));

/** A new PRD of a fresh owner, made public. */
const publicDocument = Effect.fn("publicDocument")(function* (name: string, markdown: string) {
  const owner = yield* signIn(address(name));
  const doc = (yield* post(
    `/api/workspaces/${owner.workspaceId}/documents`,
    { clientId: name, title: name, markdown },
    owner.cookie,
  ).pipe(Effect.flatMap(answerOf(Document)))).body;
  const published = yield* change(doc.id, owner.cookie, {
    visibility: "public",
    acknowledged: true,
  });
  expect(published.status).toBe(204);
  return { doc, owner, url: `/w/${owner.workspaceId}/d/${doc.id}` };
});

it.effect("a search of hundreds of words answers with documents that match its first sixteen", () =>
  Effect.gen(function* () {
    yield* migrate;
    const words = Array.makeBy(200, (n) => "kite" + n);
    const { doc } = yield* publicDocument(
      "many-words",
      "# Many\n\n" + Array.join(Array.take(words, 16), " "),
    );
    const response = yield* send("/api/public/documents?q=" + Array.join(words, "%20"));
    expect(response.status).toBe(200);
    const found = yield* bodyOf(response);
    expect(found).toContain(doc.id);
  }),
);

it.effect(
  "a public page sent with a revoked agent token is the Not available page, not a 500",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const { url } = yield* publicDocument("revoked-token", "# Revoked\n\nHarrier.");
      const response = yield* send(url, {
        authorization: "Bearer cagt_abcdefghijkl_" + String.repeat(43)("A"),
      });
      expect(response.status).toBe(401);
      const text = yield* bodyOf(response);
      expect(text).toContain("noindex");
      expect(text).not.toContain("Harrier");
    }),
);

it.effect("public pages and discovery are revalidated by an ETag, never stored", () =>
  Effect.gen(function* () {
    yield* migrate;
    const { url } = yield* publicDocument("etag", "# Etag\n\nGoshawk.");
    yield* Effect.forEach([url, "/explore", "/sitemap.xml"], (route) =>
      Effect.gen(function* () {
        const first = yield* send(route);
        const tag = first.headers.get("etag");
        expect({ route, cache: first.headers.get("cache-control"), tagged: tag !== null }).toEqual({
          route,
          cache: "no-cache",
          tagged: true,
        });
        // The tag itself, its weak form, a list holding it and * all name the copy the client has.
        const validators = Array.map(
          [tag ?? "", "W/" + (tag ?? ""), '"other", ' + (tag ?? "") + ' , W/"more"', "*"],
          (validator) => send(route, { "if-none-match": validator }),
        );
        const again = yield* Effect.all(validators);
        expect({ route, statuses: Array.map(again, (each) => each.status) }).toEqual({
          route,
          statuses: [304, 304, 304, 304],
        });
        const stale = yield* send(route, { "if-none-match": '"other", W/"more"' });
        expect({ route, status: stale.status }).toEqual({ route, status: 200 });
      }),
    );
    const missing = yield* send(url + "x");
    expect(missing.headers.get("cache-control")).toBe("no-store");
  }),
);

it.effect(
  "publication that cannot refresh the room's index still answers 204 and leaves cron the index",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("refresh-fails"));
      const doc = (yield* post(
        `/api/workspaces/${owner.workspaceId}/documents`,
        { clientId: "refresh-fails", title: "Refresh", markdown: "# Refresh\n\nKite." },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Document)))).body;
      const failing = webWith((stub, input, init) =>
        new Request(input, init)
          .text()
          .then((body) =>
            String.includes("refreshPublicIndex")(body)
              ? new Response("unavailable", { status: 503 })
              : stub.fetch(input, init),
          ),
      );
      const published = yield* change(
        doc.id,
        owner.cookie,
        { visibility: "public", acknowledged: true },
        failing.handler,
      );
      expect(published.status).toBe(204);
      const rows = yield* Effect.promise(() =>
        env.DB.batch([
          env.DB.prepare("select visibility from documents where id=?").bind(doc.id),
          env.DB.prepare("select document_id from public_search_backfill where document_id=?").bind(
            doc.id,
          ),
          env.DB.prepare(
            "select id from pending_revocations where json_extract(document_ids,'$[0]')=?",
          ).bind(doc.id),
        ]),
      );
      expect(Array.map(rows, (each) => each.results)).toEqual([
        [{ visibility: "public" }],
        [{ document_id: doc.id }],
        [],
      ]);
    }),
);

it.effect("making a PRD private succeeds while saves keep moving its current revision", () =>
  Effect.gen(function* () {
    yield* migrate;
    const { doc, owner } = yield* publicDocument("busy-private", "# Busy\n\nMerlin.");
    // Every visibility batch lands just after a save has mirrored a newer head into D1.
    const db = new Proxy(env.DB, {
      get: (target, key) =>
        key === "batch"
          ? (statements: Array<D1PreparedStatement>) =>
              target
                .prepare("update documents set current_prd=? where id=?")
                .bind(randomId("rev"), doc.id)
                .run()
                .then(() => target.batch(statements))
          : key === "prepare"
            ? (query: string) => target.prepare(query)
            : Reflect.get(target, key),
    });
    const hidden = yield* change(
      doc.id,
      owner.cookie,
      { visibility: "private" },
      webOver(Struct.assign(env, { DB: db })).handler,
    );
    expect(hidden.status).toBe(204);
    const row = yield* Effect.promise(() =>
      env.DB.prepare("select visibility from documents where id=?").bind(doc.id).first(),
    );
    expect(row).toEqual({ visibility: "private" });
  }),
);
