import { env } from "cloudflare:workers";
import { WellFormedText } from "@prddd/contract";
import { RevisionBody, Revision, StaleRevision } from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { Array, Effect, Schema, String } from "effect";
import { addDocument, address, answerOf, migrate, post, send, signIn } from "./hosted-fixture.ts";

it.effect(
  "saves, deduplicates, refuses stale drafts, and restores an immutable revision through the HTTP API",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("revision"));
      const doc = yield* addDocument(owner.workspaceId, owner.userId);
      const path = `/api/documents/${doc}/revisions`;
      const save = (base: RevisionBody["id"] | null, markdown: string, clientId: string) =>
        post(path, { kind: "prd", base, markdown, clientId }, owner.cookie);
      const first = yield* save(null, "# First", "one").pipe(
        Effect.flatMap(answerOf(RevisionBody)),
      );
      expect(first.status).toBe(201);
      expect(first.body.number).toBe(1);
      expect(first.body.markdown).toContain("{#prd.first}");
      expect(first.body.author.name).toBe(owner.name);
      const same = yield* save(first.body.id, first.body.markdown, "same").pipe(
        Effect.flatMap(answerOf(RevisionBody)),
      );
      expect(same.body.id).toBe(first.body.id);
      const second = yield* save(first.body.id, "# Second", "two").pipe(
        Effect.flatMap(answerOf(RevisionBody)),
      );
      expect(second.body.parent).toBe(first.body.id);
      const stale = yield* save(first.body.id, "# Wrong", "three").pipe(
        Effect.flatMap(answerOf(StaleRevision)),
      );
      expect(stale.status).toBe(409);
      expect(stale.body.current).toEqual(second.body);
      const retry = yield* save(null, "# First", "one").pipe(
        Effect.flatMap(answerOf(RevisionBody)),
      );
      expect(retry.body).toEqual(first.body);
      const competing = yield* Effect.all(
        [save(second.body.id, "# A", "edit-a"), save(second.body.id, "# B", "edit-b")],
        { concurrency: 2 },
      );
      expect(Array.map(competing, (r) => r.status)).toEqual(expect.arrayContaining([201, 409]));
      const rejected = yield* Effect.fromOption(
        Array.findFirst(competing, (r) => r.status === 409),
      );
      const accepted = yield* Effect.fromOption(
        Array.findFirst(competing, (r) => r.status === 201),
      );
      const third = yield* answerOf(RevisionBody)(accepted);
      const conflict = yield* answerOf(StaleRevision)(rejected);
      expect(conflict.body.current).toEqual(third.body);
      const fourth = yield* save(third.body.id, "# Fourth", "edit-four").pipe(
        Effect.flatMap(answerOf(RevisionBody)),
      );
      const restored = yield* post(
        `/api/documents/${doc}/restore`,
        { base: fourth.body.id, revision: first.body.id, clientId: "restore" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(RevisionBody)));
      expect(restored.status).toBe(201);
      expect(restored.body).toMatchObject({
        number: 5,
        restoredFrom: first.body.id,
        parent: fourth.body.id,
        markdown: first.body.markdown,
      });
      const history = yield* send(path + "?kind=prd", { cookie: owner.cookie }).pipe(
        Effect.flatMap(answerOf(Schema.Array(Revision))),
      );
      expect(Array.map(history.body, (r) => r.number)).toEqual([5, 4, 3, 2, 1]);
      const earliest = yield* send(path + "/" + first.body.id, { cookie: owner.cookie }).pipe(
        Effect.flatMap(answerOf(RevisionBody)),
      );
      expect(earliest.body).toEqual(first.body);
      const mirror = yield* Effect.promise(() =>
        env.DB.prepare("select current_prd from documents where id=?")
          .bind(doc)
          .first<string>("current_prd"),
      );
      expect(mirror).toBe(restored.body.id);
      const other = yield* addDocument(owner.workspaceId, owner.userId);
      const unrelated = yield* send(`/api/documents/${other}/revisions/${first.body.id}`, {
        cookie: owner.cookie,
      });
      expect(unrelated.status).toBe(404);
      const blob = String.repeat(512 * 1024 + 10)("a");
      const large = yield* save(restored.body.id, blob, "large").pipe(
        Effect.flatMap(answerOf(RevisionBody)),
      );
      expect(large.status).toBe(201);
      const object = yield* Effect.promise(() =>
        env.BLOBS.head(`revisions/${doc}/${large.body.id}.md`),
      );
      expect(object?.size).toBe(large.body.bytes);
      const huge = yield* save(large.body.id, String.repeat(5 * 1024 * 1024 + 1)("a"), "oversize");
      expect(huge.status).toBe(400);
    }),
);

it.effect.prop(
  "accepted saves form a gap-free chain across retries",
  [
    Schema.Array(WellFormedText.check(Schema.isMinLength(1), Schema.isMaxLength(80))).check(
      Schema.isMinLength(2),
      Schema.isMaxLength(5),
    ),
  ],
  ([values]) =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("chain"));
      const doc = yield* addDocument(owner.workspaceId, owner.userId, "public");
      const path = `/api/documents/${doc}/revisions`;
      let base: RevisionBody["id"] | null = null;
      const ids = yield* Effect.forEach(values, (value, index) =>
        Effect.gen(function* () {
          const payload = {
            base,
            kind: "spec",
            clientId: String.padStart(3, "0")(index.toString()),
            markdown: `Revision ${index}: ${value}`,
          };
          const { body, status } = yield* post(path, payload, owner.cookie).pipe(
            Effect.flatMap(answerOf(RevisionBody)),
          );
          expect(status).toBe(201);
          expect(body.number).toBe(index + 1);
          expect(body.parent).toBe(base);
          base = body.id;
          return body.id;
        }),
      );
      const list = yield* send(path + "?kind=spec", { cookie: owner.cookie }).pipe(
        Effect.flatMap(answerOf(Schema.Array(Revision))),
      );
      expect(Array.map(list.body, (item) => item.id)).toEqual(Array.reverse(ids));
      const anon = yield* send(path + "?kind=spec");
      expect(anon.status).toBe(404);
    }),
  { arbitrary: { runs: 3 } },
);
