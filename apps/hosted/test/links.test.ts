import { env } from "cloudflare:workers";
import { Backlink, Document, ResolvedLink, RevisionBody } from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  address,
  answerOf,
  bindings,
  migrate,
  post,
  send,
  signIn,
  webWith,
  origin,
} from "./hosted-fixture.ts";
import { backfillDocumentLinks } from "../src/d1/links.ts";

const endpoint = (id: string, suffix: string) => "/api/documents/" + id + "/" + suffix;
const visible = (id: string, v: string) =>
  Effect.promise(() =>
    env.DB.prepare("update documents set visibility=?,access_epoch=access_epoch+1 where id=?")
      .bind(v, id)
      .run(),
  );

it.effect(
  "indexes ordinary Markdown on create, edit and restore and filters link previews for each reader",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("link-owner"));
      const create = (title: string, markdown: string) =>
        post(
          `/api/workspaces/${owner.workspaceId}/documents`,
          { title, markdown, clientId: title },
          owner.cookie,
        ).pipe(
          Effect.flatMap(answerOf(Document)),
          Effect.map((r) => r.body),
        );
      const target = yield* create("Secret target", "# Goal {#prd.goal}\n\nPrivate body.");
      const href = "doc:" + target.id + "#prd.goal";
      const source = yield* create(
        "Source",
        `# Source {#prd.source}\n\n[Read](${href})\n\n\`\`\`md\n[Fake](doc:doc_aaaaaaaaaaaa)\n\`\`\``,
      );
      const outgoing = (cookie: string) =>
        send(endpoint(source.id, "links"), { cookie }).pipe(
          Effect.flatMap(answerOf(Schema.Array(ResolvedLink))),
          Effect.map((r) => r.body),
        );
      const incoming = (cookie: string) =>
        send(endpoint(target.id, "backlinks"), { cookie }).pipe(
          Effect.flatMap(answerOf(Schema.Array(Backlink))),
          Effect.map((r) => r.body),
        );
      const mine = yield* outgoing(owner.cookie);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        state: "readable",
        title: "Secret target",
        sectionTitle: "Goal",
        href,
      });
      yield* visible(source.id, "public");
      const hiddenTarget = yield* outgoing("");
      expect(hiddenTarget).toEqual([{ href, state: "unavailable" }]);
      const page = yield* send(`/w/${owner.workspaceId}/d/${source.id}-source`, {
        cookie: owner.cookie,
      });
      const html = yield* Effect.promise(() => page.text());
      expect(html).toContain("No access");
      expect(html).not.toContain("Secret target");
      expect(html).not.toContain("Private body.");
      yield* visible(target.id, "public");
      const publicSources = yield* incoming("");
      expect(publicSources).toMatchObject([
        { id: source.id, section: "prd.source", sectionTitle: "Source" },
      ]);
      yield* visible(source.id, "private");
      const hiddenSources = yield* incoming("");
      expect(hiddenSources).toEqual([]);
      const saved = yield* post(
        endpoint(source.id, "revisions"),
        { kind: "prd", base: source.current.prd, clientId: "no-links", markdown: "# No links" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(RevisionBody)));
      const removedSources = yield* incoming(owner.cookie);
      expect(removedSources).toEqual([]);
      const restored = yield* post(
        endpoint(source.id, "restore"),
        { revision: source.current.prd, base: saved.body.id, clientId: "restore" },
        owner.cookie,
      );
      expect(restored.status).toBe(201);
      const restoredSources = yield* incoming(owner.cookie);
      expect(restoredSources).toHaveLength(1);
      yield* Effect.promise(() =>
        env.DB.batch([
          env.DB.prepare("delete from document_links"),
          env.DB.prepare("insert into document_link_backfill(document_id) values(?)").bind(
            source.id,
          ),
        ]),
      );
      yield* backfillDocumentLinks.pipe(Effect.provide(bindings));
      const reindexedTargets = yield* outgoing(owner.cookie);
      expect(reindexedTargets).toHaveLength(1);
    }),
);

it.effect("a target revoked while another target is loading cannot contribute a preview", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("links-revoked-mid-read"));
    const create = (name: string, markdown: string) =>
      post(
        `/api/workspaces/${owner.workspaceId}/documents`,
        { title: name, clientId: name, markdown },
        owner.cookie,
      ).pipe(
        Effect.flatMap(answerOf(Document)),
        Effect.map((r) => r.body),
      );
    const a = yield* create("Alpha", "# Alpha");
    const b = yield* create("Bravo", "# Bravo");
    const first = a.id < b.id ? a.id : b.id;
    const src = yield* create("Both", `# Both\n[A](doc:${a.id}) [B](doc:${b.id})`);
    yield* Effect.forEach([a, b, src], (d) => visible(d.id, "public"));
    let reads = 0;
    const race = webWith((stub, input, init) => {
      reads++;
      // The third room call is the second target's first, after the first target has been read.
      if (reads !== 3) return stub.fetch(input, init);
      return env.DB.prepare(
        "update documents set visibility='private',access_epoch=access_epoch+1 where id=?",
      )
        .bind(first)
        .run()
        .then(() => stub.fetch(input, init));
    });
    const parsed = yield* Effect.promise(() =>
      race.handler(new Request(origin + endpoint(src.id, "links"))),
    ).pipe(Effect.flatMap(answerOf(Schema.Array(ResolvedLink))));
    expect(parsed.status).toBe(200);
    expect(parsed.body).toContainEqual({ href: "doc:" + first, state: "unavailable" });
  }),
);

it.effect("a link preview shows the target's head even while the directory mirror lags", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("links-lagging-mirror"));
    const create = (name: string, markdown: string) =>
      post(
        `/api/workspaces/${owner.workspaceId}/documents`,
        { title: name, clientId: name, markdown },
        owner.cookie,
      ).pipe(
        Effect.flatMap(answerOf(Document)),
        Effect.map((r) => r.body),
      );
    const target = yield* create("Target", "# Target\n\nOldsecret plans.");
    const cleaned = yield* post(
      endpoint(target.id, "revisions"),
      {
        kind: "prd",
        base: target.current.prd,
        clientId: "clean",
        markdown: "# Target\n\nCleaned.",
      },
      owner.cookie,
    );
    expect(cleaned.status).toBe(201);
    // The mirror of the cleaned save never reached D1.
    yield* Effect.promise(() =>
      env.DB.prepare("update documents set current_prd=? where id=?")
        .bind(target.current.prd, target.id)
        .run(),
    );
    const source = yield* create("Pointer", `# Pointer\n\n[T](doc:${target.id})`);
    yield* Effect.forEach([target, source], (d) => visible(d.id, "public"));
    const previews = yield* send(endpoint(source.id, "links")).pipe(
      Effect.flatMap(answerOf(Schema.Array(ResolvedLink))),
      Effect.map((r) => r.body),
    );
    expect(previews).toMatchObject([
      { state: "readable", excerpt: expect.stringContaining("Cleaned.") },
    ]);
  }),
);
