import { Event, PrdSectionId } from "@prddd/contract";
import {
  DocumentId,
  EventId,
  Me,
  NotFound,
  InvalidInput,
  StaleAuthorization,
  RoomMessage,
  RoomSnapshot,
  newId,
  randomId,
  UserId,
  type WorkspaceId,
} from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import {
  applyD1Migrations,
  evictDurableObject,
  runInDurableObject,
  type D1Migration,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  Array,
  DateTime,
  Deferred,
  Effect,
  Layer,
  MutableRef,
  Option,
  Order,
  Queue,
  Ref,
  Schema,
  String,
  Struct,
} from "effect";
import { HttpRouter } from "effect/http";
import { SqlClient, SqlSchema } from "effect/sql";

import { AccountSettings } from "../src/auth.ts";
import { HostedEnv } from "../src/env.ts";
import { ReportedFailures } from "../src/http/reported-failures.ts";
import { Routes } from "../src/http/routes.ts";
import { Mailer, type Mail } from "../src/mailer.ts";
import type { PrdRoom, RoomServices } from "../src/room/room.ts";
import { withRoom, type RoomEvent } from "../src/room/rpc.ts";
import { SocketAttachmentJson, Sockets } from "../src/room/sockets.ts";
import { RoomState } from "../src/room/store.ts";
import { Counter, MIN_EPOCH, RoomWrites } from "../src/room/writes.ts";

declare global {
  namespace Cloudflare {
    interface Env {
      readonly MIGRATIONS: D1Migration[];
    }
  }
}

const origin = "https://hosted.test";

const outbox = Ref.makeUnsafe<ReadonlyArray<Mail>>([]);
const bindings = HostedEnv.layer(env);
const web = HttpRouter.toWebHandler(
  Routes.pipe(
    Layer.provide(
      Layer.mergeAll(
        bindings,
        AccountSettings.layer.pipe(Layer.provide(bindings)),
        Mailer.test(outbox),
      ),
    ),
    Layer.provide(ReportedFailures),
  ),
);

/**
 * The Worker's routes, with `fetchRoom` in front of each room's `fetch`: a test can act between
 * the Worker's decision and the room's answer.
 */
const webWith = (
  fetchRoom: (stub: Fetcher, input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) => {
  const rooms = new Proxy(env.ROOMS, {
    get: (target, key) =>
      key === "getByName"
        ? (name: string) =>
            new Proxy(target.getByName(name), {
              get: (stub, member) =>
                member === "fetch"
                  ? (input: RequestInfo | URL, init?: RequestInit) => fetchRoom(stub, input, init)
                  : Reflect.get(stub, member),
            })
        : Reflect.get(target, key),
  });
  const routed = HostedEnv.layer(Struct.assign(env, { ROOMS: rooms }));
  return HttpRouter.toWebHandler(
    Routes.pipe(
      Layer.provide(
        Layer.mergeAll(
          routed,
          AccountSettings.layer.pipe(Layer.provide(routed)),
          Mailer.test(outbox),
        ),
      ),
      Layer.provide(ReportedFailures),
    ),
  );
};

const migrate = Effect.promise(() => applyD1Migrations(env.DB, env.MIGRATIONS));

const send = (path: string, headers: Record<string, string> = {}) =>
  Effect.promise(() => web.handler(new Request(`${origin}${path}`, { headers })));

/** A JSON `POST` to `path`. */
const post = (path: string, body: unknown) =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(body).pipe(
    Effect.orDie,
    Effect.flatMap((text) =>
      Effect.promise(() =>
        web.handler(
          new Request(`${origin}${path}`, {
            body: text,
            headers: { "content-type": "application/json", origin },
            method: "POST",
          }),
        ),
      ),
    ),
  );

/** A response's status and its JSON body decoded with `schema`. */
const answerOf = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  Effect.fn("answerOf")(function* (response: Response) {
    const body = yield* Effect.promise(() => response.json());
    return { body: yield* Schema.decodeUnknownEffect(schema)(body), status: response.status };
  });

/** A fresh address for each sign-up, so tests that share the database never share a person. */
const address = (name: string) => `${name}-${randomId("t")}@example.test`;

/** Signs `email` in with a magic link: the session's cookie, the person and their workspace. */
const signIn = Effect.fn("signIn")(function* (email: string) {
  const asked = yield* post("/api/auth/sign-in/magic-link", { callbackURL: "/", email });
  expect(asked.status).toBe(200);
  const sent = yield* Ref.get(outbox);
  const mail = yield* Effect.fromOption(Array.last(sent));
  const link = yield* Effect.fromOption(
    Array.findFirst(
      String.split(mail.text, "\n"),
      String.startsWith(`${origin}/api/auth/magic-link/verify`),
    ),
  );
  const opened = yield* Effect.promise(() => web.handler(new Request(link)));
  const cookie = Array.join(
    Array.map(opened.headers.getSetCookie(), (each) => Array.headNonEmpty(String.split(each, ";"))),
    "; ",
  );
  const { body: me } = yield* Effect.flatMap(send("/api/me", { cookie }), answerOf(Me));
  const personal = yield* Effect.fromOption(Array.head(me.workspaces));
  return { cookie, name: me.user.name, userId: me.user.id, workspaceId: personal.id };
});

const at = "2026-11-29T00:00:00.000Z";

/** A document in `workspaceId`, private unless asked, that gives members `edit`. */
const addDocument = Effect.fn("addDocument")(function* (
  workspaceId: WorkspaceId,
  createdBy: UserId,
  visibility: "private" | "public" = "private",
) {
  const sql = yield* SqlClient.SqlClient;
  const id = yield* newId.document;
  yield* sql`insert into documents (id, workspace_id, title, visibility, member_access, current_prd, created_by, created_at, updated_at)
    values (${id}, ${workspaceId}, 'Launch', ${visibility}, 'edit', ${randomId("rev")}, ${createdBy}, ${at}, ${at})`;
  return id;
}, Effect.provide(bindings));

/** Runs `effect` inside the room of `document`, with the room's services, as a call into it would. */
const inRoom = <A, E>(document: DocumentId, effect: Effect.Effect<A, E, RoomServices>) =>
  Effect.promise(() =>
    runInDurableObject(env.ROOMS.getByName(document), (room: PrdRoom) => room.run(effect)),
  );

/** Tears the room's instance down as hibernation does: its storage and its sockets are kept. */
const hibernate = (document: DocumentId) =>
  Effect.promise(() => evictDurableObject(env.ROOMS.getByName(document)));

/** The Worker's `appendEvents` call into the room of `document`. */
const append = (document: DocumentId, epoch: number, events: ReadonlyArray<RoomEvent>) =>
  withRoom(env.ROOMS.getByName(document), (room) => room.appendEvents({ epoch, events }));

/** The `n`th of a run of distinct events, with an ID made from `n`. */
const eventOf = (n: number) =>
  Effect.map(
    Schema.decodeEffect(Event)({ status: "running", taskId: `t${n}`, ts: at }),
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

it.effect(
  "an anonymous socket retry returns not-found when a public document becomes private",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const document = yield* addDocument(owner.workspaceId, owner.userId, "public");
      const floor = yield* Schema.encodeEffect(Counter)(1);
      yield* inRoom(
        document,
        RoomState.use((state) => state.set(MIN_EPOCH, floor)),
      );
      const attempts = MutableRef.make(0);
      const racing = webWith((stub, input, init) => {
        MutableRef.increment(attempts);
        expect(MutableRef.get(attempts)).toBe(1);
        return env.DB.prepare(
          "update documents set visibility = 'private', access_epoch = 1 where id = ?",
        )
          .bind(document)
          .run()
          .then(() => stub.fetch(input, init));
      });
      const response = yield* Effect.promise(() =>
        racing.handler(
          new Request(`${origin}/api/documents/${document}/live`, {
            headers: { upgrade: "websocket" },
          }),
        ),
      );
      expect(MutableRef.get(attempts)).toBe(1);
      const { status, body } = yield* answerOf(NotFound)(response);
      expect([status, body.code]).toEqual([404, "not-found"]);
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
  }),
);
