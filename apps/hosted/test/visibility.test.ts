import { backfillPublicSearch } from "../src/d1/search.ts";
import { env } from "cloudflare:workers";
import { Document, RevisionBody } from "@prddd/contract/hosted";
import { it, expect } from "@effect/vitest";
import { Deferred, Effect, Option, Schema } from "effect";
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
  webWith,
} from "./hosted-fixture.ts";

const change = (id: string, cookie: string, payload: unknown) =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(payload).pipe(
    Effect.orDie,
    Effect.flatMap((body) =>
      Effect.promise(() =>
        web.handler(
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
      const nope = yield* change(doc.body.id, owner.cookie, { visibility: "public" });
      expect(nope.status).toBe(400);
      const published = yield* change(doc.body.id, owner.cookie, {
        visibility: "public",
        acknowledged: true,
      });
      expect(published.status).toBe(204);
      const rendered = yield* send(url).pipe(Effect.flatMap(bodyOf));
      expect(rendered).toContain("<article");
      expect(rendered).toContain("Milestone Kestrel.");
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
