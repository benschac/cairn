import { WellFormedText } from "@prddd/contract";
import { DocumentId, RevisionId } from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { evictDurableObject, reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Array, Effect, Exit, MutableRef, Option, Predicate, Schema, String } from "effect";
import { identity } from "effect/Function";
import { SqlClient, SqlSchema } from "effect/sql";

import { BlobMissing, Blobs, blobKey, type StoredBody } from "../src/blobs.ts";
import { PrdRoom, type RoomServices } from "../src/room/room.ts";
import { RoomState } from "../src/room/store.ts";

/** Runs `effect` inside the room of `document`, with the room's services, as a call into it would. */
const inRoom = <A, E>(
  document: DocumentId,
  effect: Effect.Effect<A, E, RoomServices>,
): Effect.Effect<A> =>
  Effect.promise(() =>
    runInDurableObject(env.ROOMS.getByName(document), (room: PrdRoom) => room.run(effect)),
  );

/**
 * Empties every room and the bucket. A generated ID can repeat, and a case must not see what an
 * earlier one wrote.
 */
const fresh = Effect.promise(() => reset());

/** The room's instance is torn down, and its storage kept; the next call wakes it. */
const evict = (document: DocumentId) =>
  Effect.promise(() => evictDurableObject(env.ROOMS.getByName(document)));

/** A body of `chars` two-byte characters, so its size in bytes is twice its length. */
const bodyOf = (chars: number) => String.repeat(chars)("é");

/** The spec's cutoff, written out here so a change to the constant in `blobs.ts` fails the tests. */
const SPECIFIED_LIMIT = 524_288;

const TwoBytesEach = SPECIFIED_LIMIT / 2;

/** A key of the room's state: text SQLite can hold, and not empty. */
const Key = WellFormedText.check(Schema.isMinLength(1));

const Distinct = Schema.Tuple([DocumentId, DocumentId]).check(
  Schema.makeFilter(([a, b]) => a !== b),
);

const AppliedMigration = Schema.Struct({ migrationId: Schema.Int, name: Schema.String });
const appliedMigrations = SqlSchema.findAll({
  Request: Schema.Void,
  Result: AppliedMigration,
  execute: () =>
    Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql`select migration_id, name from effect_sql_migrations order by migration_id`,
    ),
});

it.effect.prop(
  "a room that is evicted and woken keeps its SQLite rows",
  [DocumentId, Key, WellFormedText],
  ([document, key, value]) =>
    Effect.gen(function* () {
      yield* fresh;
      const instances = MutableRef.make<ReadonlyArray<PrdRoom>>([]);
      const remember = (room: PrdRoom) => {
        MutableRef.update(instances, Array.append(room));
      };
      yield* inRoom(
        document,
        RoomState.use((state) => state.set(key, value)),
      );
      yield* Effect.promise(() =>
        runInDurableObject(env.ROOMS.getByName(document), (room: PrdRoom) => remember(room)),
      );
      yield* evict(document);
      const woken = yield* inRoom(
        document,
        RoomState.use((state) => state.get(key)),
      );
      yield* Effect.promise(() =>
        runInDurableObject(env.ROOMS.getByName(document), (room: PrdRoom) => remember(room)),
      );
      const [before, after] = MutableRef.get(instances);
      expect(after).not.toBe(before);
      expect(woken).toEqual(Option.some(value));
    }),
  { arbitrary: { runs: 10 } },
);

it.effect.prop(
  "a room's migrations run once, however many times the room wakes",
  [DocumentId, Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))],
  ([document, evictions]) =>
    Effect.gen(function* () {
      yield* fresh;
      const first = yield* inRoom(document, appliedMigrations(undefined));
      yield* Effect.forEach(
        Array.makeBy(evictions, identity),
        () => evict(document).pipe(Effect.andThen(inRoom(document, Effect.void))),
        { discard: true },
      );
      const later = yield* inRoom(document, appliedMigrations(undefined));
      expect(Array.map(first, ({ name }) => name)).toContain("room_state");
      expect(later).toEqual(first);
    }),
  { arbitrary: { runs: 10 } },
);

it.effect.prop(
  "one document's room holds none of another's rows",
  [Distinct, Key, WellFormedText],
  ([[mine, other], key, value]) =>
    Effect.gen(function* () {
      yield* fresh;
      yield* inRoom(
        mine,
        RoomState.use((state) => state.set(key, value)),
      );
      const seen = yield* inRoom(
        other,
        RoomState.use((state) => state.get(key)),
      );
      expect(seen).toEqual(Option.none());
    }),
  { arbitrary: { runs: 10 } },
);

it.effect.prop(
  "a key written twice holds the second value",
  [DocumentId, Key, WellFormedText, WellFormedText],
  ([document, key, first, second]) =>
    Effect.gen(function* () {
      yield* fresh;
      const read = yield* inRoom(
        document,
        Effect.gen(function* () {
          const state = yield* RoomState;
          yield* state.set(key, first);
          yield* state.set(key, second);
          return yield* state.get(key);
        }),
      );
      expect(read).toEqual(Option.some(second));
    }),
  { arbitrary: { runs: 10 } },
);

/** Stores `markdown` through the room, wakes the room again, reads it back and says where it went. */
const roundTrip = Effect.fn("roundTrip")(function* (
  document: DocumentId,
  revision: RevisionId,
  markdown: string,
) {
  const stored: StoredBody = yield* inRoom(
    document,
    Blobs.use((blobs) => blobs.store(document, revision, markdown)),
  );
  yield* evict(document);
  const read = yield* inRoom(
    document,
    Blobs.use((blobs) => blobs.read(stored)),
  );
  const inR2 = yield* Effect.promise(() => env.BLOBS.head(blobKey(document, revision)));
  return { inR2: Predicate.isNotNull(inR2), read, stored };
});

it.effect.prop(
  "a body goes to R2 exactly when it is over 512 KiB, and reads back unchanged",
  [DocumentId, RevisionId, Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400_000 }))],
  ([document, revision, chars]) =>
    Effect.gen(function* () {
      yield* fresh;
      const markdown = bodyOf(chars);
      const { inR2, read, stored } = yield* roundTrip(document, revision, markdown);
      expect(read).toBe(markdown);
      expect(stored.bytes).toBe(chars * 2);
      expect(inR2).toBe(chars * 2 > SPECIFIED_LIMIT);
      expect(Predicate.isNotNull(stored.bodyKey)).toBe(inR2);
    }),
  { arbitrary: { runs: 8 } },
);

it.effect.prop(
  "a body of exactly 512 KiB stays in the room, and one byte more goes to R2",
  [DocumentId, RevisionId],
  ([document, revision]) =>
    Effect.gen(function* () {
      yield* fresh;
      const atLimit = yield* roundTrip(document, revision, bodyOf(TwoBytesEach));
      expect(atLimit.stored.bodyKey).toBeNull();
      expect(atLimit.inR2).toBe(false);
      const over = yield* roundTrip(document, revision, `${bodyOf(TwoBytesEach)}a`);
      expect(over.stored.bodyKey).toBe(blobKey(document, revision));
      expect(over.inR2).toBe(true);
    }),
  { arbitrary: { runs: 3 } },
);

it.effect.prop(
  "a revision body of 600 KiB goes to R2 at revisions/<document>/<revision>.md and reads back unchanged",
  [DocumentId, RevisionId],
  ([document, revision]) =>
    Effect.gen(function* () {
      yield* fresh;
      const markdown = String.repeat(20_000)("# A heading\n\nA line of the body.\n");
      const { inR2, read, stored } = yield* roundTrip(document, revision, markdown);
      expect(stored.bytes).toBeGreaterThan(600 * 1024);
      expect(stored.bodyKey).toBe(`revisions/${document}/${revision}.md`);
      expect(stored.body).toBeNull();
      expect(inR2).toBe(true);
      expect(read).toBe(markdown);
    }),
  { arbitrary: { runs: 2 } },
);

it.effect.prop(
  "a body that starts with a byte order mark reads back with it, inline and in R2",
  [DocumentId, RevisionId],
  ([document, revision]) =>
    Effect.gen(function* () {
      yield* fresh;
      const inline = yield* roundTrip(document, revision, "\u{FEFF}# A title");
      expect(inline.read).toBe("\u{FEFF}# A title");
      const large = `\u{FEFF}${bodyOf(TwoBytesEach)}`;
      const blob = yield* roundTrip(document, revision, large);
      expect(blob.inR2).toBe(true);
      expect(blob.read).toBe(large);
    }),
  { arbitrary: { runs: 2 } },
);

it.effect.prop(
  "text with a lone surrogate is refused, in a body and in the room's state, and nothing is stored",
  [DocumentId, RevisionId, Key, WellFormedText],
  ([document, revision, key, text]) =>
    Effect.gen(function* () {
      yield* fresh;
      const bad = `${text}\u{D800}`;
      const refused = yield* inRoom(
        document,
        Effect.all({
          body: Effect.exit(Blobs.use((blobs) => blobs.store(document, revision, bad))),
          state: Effect.exit(RoomState.use((state) => state.set(key, bad))),
        }).pipe(Effect.map(({ body, state }) => [Exit.isFailure(body), Exit.isFailure(state)])),
      );
      expect(refused).toEqual([true, true]);
      const kept = yield* inRoom(
        document,
        RoomState.use((state) => state.get(key)),
      );
      expect(kept).toEqual(Option.none());
    }),
  { arbitrary: { runs: 5 } },
);

it.effect.prop(
  "a row that names an R2 object that is not there fails as missing",
  [DocumentId, RevisionId],
  ([document, revision]) =>
    Effect.gen(function* () {
      yield* fresh;
      const key = blobKey(document, revision);
      const failure = yield* inRoom(
        document,
        Blobs.use((blobs) =>
          blobs.read({ body: null, bodyKey: key, bytes: 1 }).pipe(
            Effect.flip,
            Effect.map((error) => ({ missing: Schema.is(BlobMissing)(error), key: error.key })),
          ),
        ),
      );
      expect(failure).toEqual({ missing: true, key });
    }),
  { arbitrary: { runs: 3 } },
);
