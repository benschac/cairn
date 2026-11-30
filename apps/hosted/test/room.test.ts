import { StatusEvent, PrdSectionId } from "@prddd/contract";
import {
  DocumentId,
  randomId,
  type UserId,
  EventId,
  Forbidden,
  NotFound,
  InvalidInput,
  StaleAuthorization,
  RoomMessage,
  RoomSnapshot,
  newId,
} from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  Array,
  DateTime,
  Deferred,
  Effect,
  MutableRef,
  Option,
  Order,
  Queue,
  Schema,
  String,
  Struct,
} from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

import { HostedEnv } from "../src/env.ts";
import type { PrdRoom, RoomServices } from "../src/room/room.ts";
import { withRoom, type RoomEvent } from "../src/room/rpc.ts";
import { SocketAttachmentJson, Sockets } from "../src/room/sockets.ts";
import { revoke, retryRevocations } from "../src/revocation.ts";
import { RoomState } from "../src/room/store.ts";
import { Counter, MIN_EPOCH, RoomWrites } from "../src/room/writes.ts";

import {
  origin,
  webWith,
  bindings,
  migrate,
  send,
  answerOf,
  address,
  signIn,
  at,
  addDocument,
} from "./hosted-fixture.ts";

/** Runs `effect` inside the room of `document`, with the room's services, as a call into it would. */
const inRoom = <A, E>(document: DocumentId, effect: Effect.Effect<A, E, RoomServices>) =>
  Effect.promise(() =>
    runInDurableObject(env.ROOMS.getByName(document), (room: PrdRoom) => room.run(effect)),
  );

/** Tears the room's instance down as hibernation does: its storage and its sockets are kept. */
const hibernate = (document: DocumentId) =>
  Effect.promise(() => evictDurableObject(env.ROOMS.getByName(document)));

/** The access of each socket the room of `document` holds whose attachment still grants one. */
const heldAccess = (document: DocumentId) =>
  Effect.promise(() =>
    runInDurableObject(env.ROOMS.getByName(document), (_room: PrdRoom, state) =>
      Array.getSomes(
        Array.map(state.getWebSockets(), (socket) =>
          Option.map(decodeAttachment(socket.deserializeAttachment()), ({ access }) => access),
        ),
      ),
    ),
  );

/** The Worker's `appendEvents` call into the room of `document`. */
const append = (document: DocumentId, epoch: number, events: ReadonlyArray<RoomEvent>) =>
  withRoom(env.ROOMS.getByName(document), (room) => room.appendEvents({ epoch, events }));

/** The `n`th of a run of distinct events, with an ID made from `n`. */
const eventOf = (n: number) =>
  Effect.map(
    Schema.decodeEffect(StatusEvent)({ status: "running", taskId: `t${n}`, ts: at }),
    (event): RoomEvent => ({ event, id: EventId.make(String.padStart(64, "0")(n.toString(16))) }),
  );

const countEvents = SqlSchema.findOne({
  Request: Schema.Void,
  Result: Schema.Struct({ count: Schema.Int }),
  execute: () =>
    Effect.flatMap(SqlClient.SqlClient, (sql) => sql`select count(*) as count from events`),
});

const stateOf = (document: DocumentId, cookie: string) =>
  Effect.map(
    Effect.flatMap(send(`/api/documents/${document}/state`, { cookie }), answerOf(RoomSnapshot)),
    ({ body }) => body,
  );

/** A browser's end of a room socket: what the room sent it, in order, and how it closed. */
interface Client {
  readonly closed: Deferred.Deferred<number>;
  readonly messages: Queue.Queue<RoomMessage>;
  readonly socket: WebSocket;
}

const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(RoomMessage));
const decodeAttachment = Schema.decodeUnknownOption(SocketAttachmentJson);
const encodeReading = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Struct({ reading: PrdSectionId })),
);

/** Says from `client` that its window is reading `reading`. */
const sendReading = (client: Client, reading: PrdSectionId) =>
  Effect.map(encodeReading({ reading }), (frame) => client.socket.send(frame));

/** Opens `GET /api/documents/:id/live` as the person signed in with `cookie`, or as nobody. */
const connect = Effect.fn("connect")(function* (document: DocumentId, cookie = "") {
  const response = yield* send(`/api/documents/${document}/live`, { cookie, upgrade: "websocket" });
  expect(response.status).toBe(101);
  const socket = yield* Effect.fromOption(Option.fromNullOr(response.webSocket));
  const messages = yield* Queue.unbounded<RoomMessage>();
  const closed = yield* Deferred.make<number>();
  socket.addEventListener("message", ({ data }) => {
    Option.map(decodeFrame(data), (message) => Queue.offerUnsafe(messages, message));
  });
  socket.addEventListener("close", ({ code }) => {
    Deferred.doneUnsafe(closed, Effect.succeed(code));
  });
  socket.accept();
  return { closed, messages, socket } satisfies Client;
});

/** The next message the room sends `client`. */
const next = (client: Client) => Queue.take(client.messages).pipe(Effect.timeout("5 seconds"));

/** The next message of `type` the room sends `client`, past any of another type. */
const nextOf = <T extends RoomMessage["type"]>(
  client: Client,
  type: T,
): Effect.Effect<Extract<RoomMessage, { readonly type: T }>, unknown> => {
  const isOfType = (message: RoomMessage): message is Extract<RoomMessage, { readonly type: T }> =>
    message.type === type;
  return Effect.flatMap(next(client), (message) =>
    isOfType(message) ? Effect.succeed(message) : nextOf(client, type),
  );
};

/** What a client holds: the state it fetched, and each message past its `seq` applied. */
const apply = (held: RoomSnapshot, message: RoomMessage): RoomSnapshot =>
  "seq" in message && message.seq > held.seq ? Struct.assign(held, { seq: message.seq }) : held;

const section = PrdSectionId.make("prd.launch.discussion");

it.effect("resending 50 events with the same IDs after a dropped socket stores 50", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const document = yield* addDocument(owner.workspaceId, owner.userId);
    const events = yield* Effect.forEach(Array.range(1, 50), eventOf);
    const agent = yield* connect(document, owner.cookie);
    const first = yield* append(document, 0, events);
    agent.socket.close(1000, "The connection dropped.");
    const again = yield* append(document, 0, events);
    const rows = yield* inRoom(document, countEvents(undefined));
    const state = yield* stateOf(document, owner.cookie);
    expect([first, again, rows, state.seq]).toEqual([
      { stored: 50 },
      { stored: 0 },
      { count: 50 },
      50,
    ]);
  }),
);

it.effect.prop(
  "each event is stored once and numbered in order, however often and in whatever batches it is sent",
  [
    Schema.Array(Schema.Int.check(Schema.isBetween({ maximum: 12, minimum: 0 }))),
    Schema.Array(Schema.Int.check(Schema.isBetween({ maximum: 12, minimum: 0 }))),
  ],
  ([first, second]) =>
    Effect.gen(function* () {
      const document = yield* newId.document;
      const stored = yield* Effect.forEach([first, second], (batch) =>
        Effect.flatMap(Effect.forEach(batch, eventOf), (events) => append(document, 0, events)),
      );
      const distinct = Array.length(Array.dedupe(Array.appendAll(first, second)));
      expect(Array.reduce(stored, 0, (total, { stored: each }) => total + each)).toBe(distinct);
      const rows = yield* inRoom(document, countEvents(undefined));
      const seq = yield* inRoom(
        document,
        RoomWrites.use((writes) => writes.seq),
      );
      expect([rows.count, seq]).toEqual([distinct, distinct]);
    }),
);

it.effect(
  "a client that missed three messages while disconnected holds the same state after state as one that stayed connected",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const document = yield* addDocument(owner.workspaceId, owner.userId);
      const events = yield* Effect.forEach(Array.range(1, 4), eventOf);
      const staying = yield* connect(document, owner.cookie);
      const leaving = yield* connect(document, owner.cookie);
      const before = yield* stateOf(document, owner.cookie);
      leaving.socket.close(1000, "The connection dropped.");
      yield* Deferred.await(leaving.closed);
      yield* Effect.forEach(Array.take(events, 3), (event) => append(document, 0, [event]));
      const missed = yield* Effect.forEach(Array.range(1, 3), () => nextOf(staying, "event"));
      expect(Array.map(missed, ({ seq }) => seq)).toEqual([1, 2, 3]);

      const returning = yield* connect(document, owner.cookie);
      const fetched = yield* stateOf(document, owner.cookie);
      expect(fetched.seq).toBe(3);
      // A message the client already has from the state is ignored.
      expect(Array.reduce(missed, fetched, apply)).toEqual(fetched);

      yield* append(document, 0, Array.drop(events, 3));
      const lastForStaying = yield* nextOf(staying, "event");
      const lastForReturning = yield* nextOf(returning, "event");
      const afterStaying = Array.reduce(Array.append(missed, lastForStaying), before, apply);
      const afterReturning = apply(fetched, lastForReturning);
      const now = yield* stateOf(document, owner.cookie);
      expect(afterReturning).toEqual(afterStaying);
      expect(afterReturning).toEqual(now);
    }),
);

it.effect("a hibernated room wakes with its sockets' attachments and its min_epoch", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const document = yield* addDocument(owner.workspaceId, owner.userId);
    const event = yield* eventOf(1);
    // As after two revocations: the document's epoch moved first, then the room's floor.
    const floor = yield* Schema.encodeEffect(Counter)(2);
    yield* Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql`update documents set access_epoch = 2 where id = ${document}`,
    ).pipe(Effect.provide(bindings));
    yield* inRoom(
      document,
      RoomState.use((state) => state.set(MIN_EPOCH, floor)),
    );

    const reader = yield* connect(document, owner.cookie);
    yield* nextOf(reader, "reading");
    yield* sendReading(reader, section);
    expect((yield* nextOf(reader, "reading")).participants).toEqual([
      { name: owner.name, section },
    ]);

    yield* hibernate(document);
    const refused = yield* Effect.flip(append(document, 1, [event]));
    const accepted = yield* append(document, 2, [event]);
    const delivered = yield* nextOf(reader, "event");
    expect([Schema.is(StaleAuthorization)(refused), accepted, delivered.seq]).toEqual([
      true,
      { stored: 1 },
      1,
    ]);

    yield* connect(document, owner.cookie);
    const { participants } = yield* nextOf(reader, "reading");
    // A woken room lists its sockets in no particular order.
    expect(
      Array.sortWith(
        participants,
        ({ section: read }) => Option.getOrElse(Option.fromNullOr(read), () => ""),
        Order.String,
      ),
    ).toEqual([
      { name: owner.name, section: null },
      { name: owner.name, section },
    ]);
  }),
);

/** A public PRD's reader with only the public floor's access, signed in or not, beside its owner. */
const publicReading = (signedIn: boolean) =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const document = yield* addDocument(owner.workspaceId, owner.userId, "public");
    const member = yield* connect(document, owner.cookie);
    const stranger = yield* signIn(address("stranger"));
    const cookie = signedIn ? stranger.cookie : "";
    const outside = yield* connect(document, cookie);
    yield* sendReading(member, section);
    yield* nextOf(member, "reading");
    const event = yield* eventOf(1);
    yield* append(document, 0, [event]);
    const delivered = yield* nextOf(member, "event");
    const visibility: RoomMessage = { seq: 2, type: "visibility", visibility: "public" };
    yield* inRoom(
      document,
      Sockets.use((sockets) => sockets.broadcast(visibility)),
    );
    // Messages reach a socket in order, so the outside reader's first is the one after the event.
    const first = yield* next(outside);
    expect([delivered.seq, first]).toEqual([1, visibility]);
  });

it.effect(
  "a reader with only the public floor's access gets neither events nor presence, signed in or not",
  () => Effect.forEach([false, true], publicReading, { discard: true }),
);

it.effect("a socket decided under an epoch the room has moved past is not opened", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const document = yield* addDocument(owner.workspaceId, owner.userId);
    const floor = yield* Schema.encodeEffect(Counter)(1);
    yield* inRoom(
      document,
      RoomState.use((state) => state.set(MIN_EPOCH, floor)),
    );
    const refused = yield* send(`/api/documents/${document}/live`, {
      cookie: owner.cookie,
      upgrade: "websocket",
    });
    // Decided twice under the stale epoch: the refusal reaches the browser, which tries again later.
    const { body, status } = yield* answerOf(Schema.Struct({ code: Schema.String }))(refused);
    expect([status, body.code]).toEqual([409, "stale-authorization"]);
    yield* Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql`update documents set access_epoch = 1 where id = ${document}`,
    ).pipe(Effect.provide(bindings));
    yield* connect(document, owner.cookie);
  }),
);

it.effect("a long name is cut where a socket keeps it, and a long section is not kept", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const document = yield* addDocument(owner.workspaceId, owner.userId);
    const kept = String.repeat(119)("é");
    yield* Effect.flatMap(
      SqlClient.SqlClient,
      (sql) =>
        sql`update "user" set name = ${`${kept}😀${String.repeat(900)("x")}`} where id = ${owner.userId}`,
    ).pipe(Effect.provide(bindings));
    const reader = yield* connect(document, owner.cookie);
    const opened = yield* nextOf(reader, "reading");
    yield* sendReading(reader, PrdSectionId.make(`prd.${String.repeat(300)("a")}`));
    yield* sendReading(reader, section);
    const read = yield* nextOf(reader, "reading");
    expect([opened.participants, read.participants]).toEqual([
      [{ name: kept, section: null }],
      [{ name: kept, section }],
    ]);
  }),
);

it.effect("a worst-case name and section fit what a hibernatable socket holds", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const document = yield* addDocument(owner.workspaceId, owner.userId);
    // Past 16,384 bytes unless the name is cut: control characters are six units each in JSON,
    // quotes two, and a character past Latin-1 makes the stored string two bytes a unit.
    const name = `東${String.repeat(119)("\x01")}${String.repeat(20_000)('"')}`;
    yield* Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql`update "user" set name = ${name} where id = ${owner.userId}`,
    ).pipe(Effect.provide(bindings));
    const reader = yield* connect(document, owner.cookie);
    yield* nextOf(reader, "reading");
    const longest = PrdSectionId.make(`prd.${String.repeat(252)("a")}`);
    yield* sendReading(reader, longest);
    const read = yield* nextOf(reader, "reading");
    expect(read.participants).toEqual([
      { name: `東${String.repeat(119)("\x01")}`, section: longest },
    ]);
  }),
);

it.effect("a socket the room refuses once as stale is decided again on fresh facts", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const document = yield* addDocument(owner.workspaceId, owner.userId);
    const floor = yield* Schema.encodeEffect(Counter)(1);
    yield* inRoom(
      document,
      RoomState.use((state) => state.set(MIN_EPOCH, floor)),
    );
    const attempts = MutableRef.make(0);
    // The first request reaches the room decided under epoch 0, after the epoch moved to 1.
    const racing = webWith((stub, input, init) => {
      MutableRef.increment(attempts);
      return MutableRef.get(attempts) === 1
        ? env.DB.prepare("update documents set access_epoch = 1 where id = ?")
            .bind(document)
            .run()
            .then(() => stub.fetch(input, init))
        : stub.fetch(input, init);
    });
    const response = yield* Effect.promise(() =>
      racing.handler(
        new Request(`${origin}/api/documents/${document}/live`, {
          headers: { cookie: owner.cookie, upgrade: "websocket" },
        }),
      ),
    );
    expect([response.status, MutableRef.get(attempts)]).toEqual([101, 2]);
  }),
);

it.effect("a socket whose session has ended is closed with 4401 at the next broadcast", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const document = yield* addDocument(owner.workspaceId, owner.userId);
    const reader = yield* connect(document, owner.cookie);
    yield* nextOf(reader, "reading");
    const ended = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
    yield* Effect.promise(() =>
      runInDurableObject(env.ROOMS.getByName(document), (_room: PrdRoom, state) =>
        Effect.runPromise(
          Effect.forEach(
            state.getWebSockets(),
            (socket) =>
              Effect.gen(function* () {
                const kept = yield* Schema.decodeUnknownEffect(SocketAttachmentJson)(
                  socket.deserializeAttachment(),
                );
                const encoded = yield* Schema.encodeEffect(SocketAttachmentJson)(
                  Struct.assign(kept, { expiresAt: ended }),
                );
                socket.serializeAttachment(encoded);
              }),
            { discard: true },
          ),
        ),
      ),
    );
    const event = yield* eventOf(1);
    yield* append(document, 0, [event]);
    const code = yield* Deferred.await(reader.closed).pipe(Effect.timeout("5 seconds"));
    const left = yield* Queue.poll(reader.messages);
    expect([code, left]).toEqual([4401, Option.none()]);
  }),
);

it.effect(
  "the socket and the state answer a person document.read refuses as they answer a missing document",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const outsider = yield* signIn(address("outsider"));
      const document = yield* addDocument(owner.workspaceId, owner.userId);
      const missing = yield* newId.document;
      const answers = yield* Effect.forEach([document, missing], (id) =>
        Effect.forEach(
          [
            send(`/api/documents/${id}/live`, { cookie: outsider.cookie, upgrade: "websocket" }),
            send(`/api/documents/${id}/state`, { cookie: outsider.cookie }),
          ],
          (request) => Effect.flatMap(request, answerOf(NotFound)),
        ),
      );
      expect(Array.flatten(answers)).toEqual(
        Array.replicate({ body: new NotFound({ message: "Not found." }), status: 404 }, 4),
      );
      const plain = yield* Effect.flatMap(
        send(`/api/documents/${document}/live`, { cookie: owner.cookie }),
        answerOf(InvalidInput),
      );
      expect([plain.status, plain.body.field]).toEqual([400, "upgrade"]);
    }),
);

it.effect("a write retried with its clientId gets its first result and is stored once", () =>
  Effect.gen(function* () {
    const document = yield* newId.document;
    const write = RoomWrites.use((writes) =>
      writes.acceptOnce({ clientId: "client-1", epoch: 0, result: Schema.Int }, (nextSeq) =>
        Effect.map(nextSeq, (seq) => ({
          messages: [{ seq, type: "visibility", visibility: "public" } satisfies RoomMessage],
          result: seq,
        })),
      ),
    );
    const results = yield* Effect.forEach(Array.range(1, 3), () => inRoom(document, write));
    const seq = yield* inRoom(
      document,
      RoomWrites.use((writes) => writes.seq),
    );
    expect([results, seq]).toEqual([[1, 1, 1], 1]);
    yield* inRoom(
      document,
      RoomWrites.use((writes) => writes.advanceFloor(1, Effect.void)),
    );
    const stale = yield* inRoom(document, Effect.flip(write));
    expect(stale).toBeInstanceOf(StaleAuthorization);
  }),
);

it.effect("revoking membership evicts an open socket and persists its authorization floor", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const member = yield* signIn(address("member"));
    const document = yield* addDocument(owner.workspaceId, owner.userId);
    yield* SqlClient.SqlClient.use(
      (sql) => sql`insert into member(id,userId,organizationId,role,createdAt)
    select ${randomId("mem")},${member.userId},organization_id,'member',0 from workspaces where id=${owner.workspaceId}`,
    ).pipe(Effect.provide(bindings));
    const reader = yield* connect(document, member.cookie);
    yield* nextOf(reader, "reading");
    const before = yield* heldAccess(document);
    yield* revoke({ kind: "member", workspace: owner.workspaceId, user: member.userId }).pipe(
      Effect.provide(bindings),
    );
    // The room let go of the socket before the removal returned, not at some later delivery.
    const after = yield* heldAccess(document);
    expect([before, after]).toEqual([["edit"], []]);
    const message = yield* nextOf(reader, "access");
    const code = yield* Deferred.await(reader.closed).pipe(Effect.timeout("5 seconds"));
    const state = yield* send(`/api/documents/${document}/state`, { cookie: member.cookie });
    expect([message.access, code, state.status]).toEqual(["none", 4403, 404]);
    yield* hibernate(document);
    const event = yield* eventOf(0);
    const rejected = yield* Effect.flip(append(document, 0, [event]));
    expect(rejected).toBeInstanceOf(StaleAuthorization);
  }),
);

it.effect("removing a member tells the rooms of the workspace's documents at once", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const member = yield* signIn(address("member"));
    const documents = yield* Effect.forEach(Array.range(1, 3), () =>
      addDocument(owner.workspaceId, owner.userId),
    );
    yield* SqlClient.SqlClient.use(
      (sql) => sql`insert into member(id,userId,organizationId,role,createdAt)
    select ${randomId("mem")},${member.userId},organization_id,'member',0 from workspaces where id=${owner.workspaceId}`,
    ).pipe(Effect.provide(bindings));
    // A room answers only once every room has been called; told one after another, the first ones give up.
    const arrived = MutableRef.make(0);
    const allArrived = yield* Deferred.make<void>();
    const gathering = new Proxy(env.ROOMS, {
      get: (target, key) =>
        key === "getByName"
          ? (name: string) => ({
              fetch: (input: RequestInfo, init?: RequestInit) => {
                if (MutableRef.incrementAndGet(arrived) === Array.length(documents))
                  Deferred.doneUnsafe(allArrived, Effect.void);
                return Effect.runPromise(
                  Deferred.await(allArrived).pipe(Effect.timeout("2 seconds")),
                ).then(() => target.getByName(name).fetch(input, init));
              },
            })
          : Reflect.get(target, key),
    });
    yield* revoke({ kind: "member", workspace: owner.workspaceId, user: member.userId }).pipe(
      Effect.provide(HostedEnv.layer(Struct.assign(env, { ROOMS: gathering }))),
    );
    const event = yield* eventOf(0);
    const refused = yield* Effect.forEach(documents, (document) =>
      Effect.match(append(document, 0, [event]), {
        onFailure: Schema.is(StaleAuthorization),
        onSuccess: () => false,
      }),
    );
    expect(refused).toEqual([true, true, true]);
  }),
);

it.effect("cron acknowledges durable revocations after a failed room delivery", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const document = yield* addDocument(owner.workspaceId, owner.userId);
    const guest = yield* signIn(address("outbox-guest"));
    yield* SqlClient.SqlClient.use(
      (sql) =>
        sql`insert into document_grants(document_id,user_id,access,granted_by,at) values(${document},${guest.userId},'read',${owner.userId},${at})`,
    ).pipe(Effect.provide(bindings));
    yield* retryRevocations.pipe(Effect.provide(bindings));
    const unavailable = new Proxy(env.ROOMS, {
      get: (target, key) =>
        key === "getByName"
          ? () => ({ fetch: () => Promise.reject(new Error("Room unavailable")) })
          : Reflect.get(target, key),
    });
    yield* revoke({ kind: "grant", document, user: guest.userId }).pipe(
      Effect.provide(HostedEnv.layer(Struct.assign(env, { ROOMS: unavailable }))),
    );
    const pending = Effect.promise(() =>
      env.DB.prepare(
        "select attempts from pending_revocations where json_extract(document_ids,'$[0]')=?",
      )
        .bind(document)
        .first<number>("attempts"),
    );
    const attempts = yield* pending;
    expect(attempts).toBe(1);
    yield* retryRevocations.pipe(Effect.provide(bindings));
    const after = yield* pending;
    expect(after).toBeNull();
    const event = yield* eventOf(0);
    const stale = yield* Effect.flip(append(document, 1, [event]));
    expect(stale).toBeInstanceOf(StaleAuthorization);
  }),
);

it.effect("withdrawing a guest grant narrows a public socket to read", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const guest = yield* signIn(address("guest"));
    const document = yield* addDocument(owner.workspaceId, owner.userId, "public");
    yield* SqlClient.SqlClient.use(
      (sql) => sql`insert into document_grants(document_id,user_id,access,granted_by,at)
      values (${document},${guest.userId},'edit',${owner.userId},${at})`,
    ).pipe(Effect.provide(bindings));
    const reader = yield* connect(document, guest.cookie);
    yield* nextOf(reader, "reading");
    yield* revoke({ kind: "grant", document, user: guest.userId }).pipe(Effect.provide(bindings));
    const updated = yield* nextOf(reader, "access");
    expect(updated.access).toEqual("read");
    const event = yield* eventOf(0);
    yield* append(document, 2, [event]);
    const visible: RoomMessage = { seq: 2, type: "visibility", visibility: "public" };
    yield* inRoom(
      document,
      Sockets.use((sockets) => sockets.broadcast(visible)),
    );
    const frame = yield* next(reader);
    expect(frame).toEqual(visible);
  }),
);

it.effect("revoking an agent advances the epoch only for its scoped documents", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const scoped = yield* addDocument(owner.workspaceId, owner.userId);
    const other = yield* addDocument(owner.workspaceId, owner.userId);
    const agent = yield* newId.agent;
    yield* SqlClient.SqlClient.use(
      (sql) => sql`insert into agents(id,workspace_id,name,for_user,scope,token_hash,created_at)
      values (${agent},${owner.workspaceId},'Worker',${owner.userId},json_object('documents',json_array(${scoped}),'actions',json_array('read')),${agent},${at})`,
    ).pipe(Effect.provide(bindings));
    yield* revoke({ kind: "agent", workspace: owner.workspaceId, agent }).pipe(
      Effect.provide(bindings),
    );
    const event = yield* eventOf(0);
    const stale = yield* Effect.flip(append(scoped, 0, [event]));
    expect(stale).toBeInstanceOf(StaleAuthorization);
    yield* append(other, 0, [event]);
  }),
);

it.effect("member removal preserves the final owner and releases exactly one seat", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("owner"));
    const second = yield* signIn(address("second-owner"));
    const doc = yield* addDocument(owner.workspaceId, owner.userId);
    const member = (user: UserId) =>
      revoke({ kind: "member", workspace: owner.workspaceId, user }).pipe(Effect.provide(bindings));
    yield* SqlClient.SqlClient.use((sql) =>
      Effect.all([
        sql`insert into member(id,userId,organizationId,role,createdAt) select ${randomId("mem")},${second.userId},organization_id,'owner',0 from workspaces where id=${owner.workspaceId}`,
        sql`update usage set members=3 where workspace_id=${owner.workspaceId}`,
      ]),
    ).pipe(Effect.provide(bindings));
    yield* member(second.userId);
    yield* member(second.userId);
    const denied = yield* Effect.flip(member(owner.userId));
    const counts = yield* Effect.promise(() =>
      env.DB.prepare(
        "select u.members,d.access_epoch from usage u join documents d on d.workspace_id=u.workspace_id where d.id=?",
      )
        .bind(doc)
        .first(),
    );
    expect(denied).toBeInstanceOf(Forbidden);
    expect(counts).toEqual({ members: 2, access_epoch: 1 });
  }),
);

it.effect(
  "a publication notice delivered after the PRD went private closes anonymous sockets with 4410",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const document = yield* addDocument(owner.workspaceId, owner.userId, "public");
      const reader = yield* connect(document);
      // Published at epoch 1, then made private at epoch 2 with a delivery that failed.
      yield* Effect.promise(() =>
        env.DB.prepare("update documents set visibility='private',access_epoch=2 where id=?")
          .bind(document)
          .run(),
      );
      yield* withRoom(env.ROOMS.getByName(document), (room) =>
        room.revoked({
          document,
          epoch: 1,
          target: { kind: "visibility", document, visibility: "public" },
        }),
      );
      const code = yield* Deferred.await(reader.closed).pipe(Effect.timeout("5 seconds"));
      expect(code).toBe(4410);
    }),
);

it.effect(
  "a publication notice delivered after a later epoch still tells readers the PRD is public",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const document = yield* addDocument(owner.workspaceId, owner.userId);
      const reader = yield* connect(document, owner.cookie);
      yield* nextOf(reader, "reading");
      // Published at epoch 1, and a grant withdrawn at epoch 2 before the publication was delivered.
      yield* Effect.promise(() =>
        env.DB.prepare("update documents set visibility='public',access_epoch=2 where id=?")
          .bind(document)
          .run(),
      );
      yield* withRoom(env.ROOMS.getByName(document), (room) =>
        room.revoked({
          document,
          epoch: 1,
          target: { kind: "visibility", document, visibility: "public" },
        }),
      );
      const message = yield* nextOf(reader, "visibility");
      expect(message.visibility).toBe("public");
    }),
);
