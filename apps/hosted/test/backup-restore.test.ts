import { createHash } from "node:crypto";
import { expect, it } from "@effect/vitest";
import { NoteId, Sha256Hex } from "@prddd/contract";
import { restoredBlobKey } from "../src/room/backup.ts";
import { type DocumentId, newId, randomId } from "@prddd/contract/hosted";
import { applyD1Migrations, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  Array,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Record,
  Schema,
  String,
  Struct,
} from "effect";
import { HttpRouter } from "effect/http";
import { BackupRoute } from "../src/backup.ts";
import { HostedEnv } from "../src/env.ts";
import { blobKey } from "../src/blobs.ts";
import { deploymentTables, identifier, roomTables } from "../src/backup/tables.ts";
import { at, origin } from "./hosted-fixture.ts";

import { withRoom } from "../src/room/rpc.ts";
import { snapshot } from "./plan-fixture.ts";
const json = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const token = "operator-fixture";
const migrate = Effect.all(
  [
    Effect.promise(() => applyD1Migrations(env.DRILL_SOURCE, env.MIGRATIONS)),
    Effect.promise(() => applyD1Migrations(env.DRILL_TARGET, env.MIGRATIONS)),
  ],
  { discard: true },
);
/** The admin routes over the source deployment, or over the separate restore destination. */
const make = (
  db: D1Database,
  destination: boolean,
  blobs: R2Bucket = destination ? env.DRILL_BLOBS : env.BLOBS,
) =>
  HttpRouter.toWebHandler(
    BackupRoute.pipe(
      Layer.provide(
        HostedEnv.layer(
          Struct.assign(env, {
            DB: db,
            ROOMS: destination ? env.DRILL_ROOMS : env.ROOMS,
            BLOBS: blobs,
            OPERATOR_TOKEN: token,
          }),
        ),
      ),
    ),
  );
const request = (route: string, body?: string, credential = token) =>
  new Request(origin + "/api/admin/" + route, {
    method: body === undefined ? "GET" : "POST",
    body: body ?? null,
    headers: { authorization: "Bearer " + credential },
  });
const call = (handler: ReturnType<typeof make>, route: string, body?: string) =>
  Effect.promise(() => handler.handler(request(route, body)));
const backupOf = (handler: ReturnType<typeof make>) =>
  call(handler, "backup").pipe(Effect.flatMap((response) => Effect.promise(() => response.text())));
const statusOf = (handler: ReturnType<typeof make>, archive: string) =>
  call(handler, "restore", archive).pipe(Effect.map((response) => response.status));

/** A small source deployment: one user, one workspace and a document whose room holds a revision and a thread. */
const seedSource = Effect.gen(function* () {
  const db = env.DRILL_SOURCE;
  const doc = yield* newId.document;
  const revision = yield* newId.revision;
  const workspace = randomId("ws");
  const root = NoteId.make(randomId("n"));
  const markdown = "# Launch\n";
  const author = yield* json({ name: "Reader", principal: { kind: "user", userId: "user" } });
  const anchor = yield* json({
    document: doc,
    on: "prd",
    quote: "Launch",
    revision,
    section: null,
  });
  yield* Effect.promise(() =>
    db.batch([
      db
        .prepare(
          "insert into user(id,name,email,emailVerified,createdAt,updatedAt) values(?,?,?,?,?,?)",
        )
        .bind("user", "Reader", "reader@example.test", 1, at, at),
      db
        .prepare("insert into organization(id,name,slug,createdAt) values(?,?,?,?)")
        .bind("org", "Drill", "drill", at),
      db
        .prepare("insert into member(id,organizationId,userId,role,createdAt) values(?,?,?,?,?)")
        .bind("member", "org", "user", "owner", at),
      db.prepare("insert into usage values(?,?,?,?,?)").bind(workspace, 1, 1, 1, 0),
      db
        .prepare("insert into workspaces values (?,?,?,?,?)")
        .bind(workspace, "org", "team", "Team", at),
      db
        .prepare("insert into documents values(?,?,?,?,?,?,?,?,?,?,?)")
        .bind(doc, workspace, "Launch", "private", "edit", revision, null, 0, "user", at, at),
    ]),
  );
  const hash = createHash("sha256").update(markdown).digest("hex");
  yield* Effect.promise(() =>
    runInDurableObject(env.ROOMS.getByName(doc), (_room, ctx) => {
      const sql = ctx.storage.sql;
      sql.exec(
        "insert into revisions values(?,?,?,?,?,?,?,?,?,?,?,?)",
        revision,
        "prd",
        1,
        null,
        doc,
        author,
        at,
        hash,
        null,
        markdown,
        null,
        markdown.length,
      );
      sql.exec("insert into current values('prd',?)", revision);
      sql.exec("insert into threads values(?,?,?,?,?,?)", root, anchor, "open", null, null, at);
      sql.exec(
        "insert into comments values(?,?,?,?,?,?,?)",
        root,
        root,
        author,
        "First.",
        at,
        null,
        1,
      );
    }),
  );
  return { doc, workspace, root, author };
});
/** Every row a backup reads or a restore writes. The pool keeps D1 between the tests of this file. */
const clear = (db: D1Database) =>
  Effect.promise(() =>
    db.batch(
      Array.map(
        Array.appendAll(
          [
            "workspace_invitations",
            "session",
            "admin_restore_entries",
            "admin_restore_claim",
            "admin_restore_runs",
          ],
          Array.reverse(deploymentTables),
        ),
        (table) => db.prepare("delete from " + identifier(table)),
      ),
    ),
  );
const reset = Effect.all([migrate, clear(env.DRILL_SOURCE), clear(env.DRILL_TARGET)], {
  discard: true,
});
const roomRows = (
  doc: DocumentId,
  query: string,
  ...bindings: ReadonlyArray<string | number | null>
) =>
  Effect.promise(() =>
    runInDurableObject(env.DRILL_ROOMS.getByName(doc), (_r, ctx) =>
      ctx.storage.sql.exec(query, ...bindings).toArray(),
    ),
  );

const rows = (text: string) =>
  Array.filter(
    String.split(text, "\n"),
    (s) => String.startsWith('{"type":"d1"')(s) || String.startsWith('{"type":"room"')(s),
  );
it.effect(
  "an operator can restore an R2-backed room to empty storage and re-export identical rows",
  () =>
    Effect.gen(function* () {
      yield* migrate;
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

it.effect("a restore never wipes a room that changed after an earlier restore filled it", () =>
  Effect.gen(function* () {
    yield* reset;
    const source = make(env.DRILL_SOURCE, false);
    const target = make(env.DRILL_TARGET, true);
    const { doc, root, author } = yield* seedSource;
    const first = yield* backupOf(source);
    const restored = yield* statusOf(target, first);
    expect(restored).toBe(200);
    // The team keeps working in the restored deployment.
    yield* roomRows(
      doc,
      "insert into comments values('later',?,?,'Written after the restore.',?,null,1) returning id",
      root,
      author,
      at,
    );
    // Later the destination's D1 is emptied while the room survives, and an older, different backup is restored.
    yield* clear(env.DRILL_TARGET);
    yield* Effect.promise(() =>
      env.DRILL_SOURCE.prepare("update documents set title='Renamed' where id=?").bind(doc).run(),
    );
    const second = yield* backupOf(source);
    expect(second).not.toBe(first);
    const refused = yield* statusOf(target, second);
    expect(refused).toBe(400);
    const kept = yield* roomRows(doc, "select id from comments where id='later'");
    expect(kept).toEqual([{ id: "later" }]);
  }),
);

it.effect("a room with more rows than a staging batch restores in a few staged objects", () =>
  Effect.gen(function* () {
    yield* reset;
    const { doc } = yield* seedSource;
    const events = 1200;
    yield* Effect.promise(() =>
      runInDurableObject(env.ROOMS.getByName(doc), (_room, ctx) =>
        ctx.storage.sql.exec(
          "with recursive n(i) as (select 1 union all select i+1 from n where i<?) insert into events select 'e'||i,i,'t1','agent','{}',? from n",
          events,
          at,
        ),
      ),
    );
    const counts = { puts: 0 };
    const counting = new Proxy(env.DRILL_BLOBS, {
      get: (bucket, key) =>
        key === "put"
          ? (...args: Parameters<R2Bucket["put"]>) => {
              counts.puts++;
              return bucket.put(...args);
            }
          : bound(bucket, key),
    });
    const archive = yield* backupOf(make(env.DRILL_SOURCE, false));
    const restored = yield* statusOf(make(env.DRILL_TARGET, true, counting), archive);
    expect(restored).toBe(200);
    expect(counts.puts).toBeLessThanOrEqual(4);
    const copied = yield* roomRows(doc, "select count(*) as n from events");
    expect(copied).toEqual([{ n: events }]);
  }),
);

/** A property of a binding, with its methods kept bound to the binding. */
const bound = (target: object, key: string | symbol) => {
  const value: unknown = Reflect.get(target, key);
  return Predicate.isFunction(value) ? value.bind(target) : value;
};
/** Runs `hook` before each query of `db` reads its rows. */
const beforeRead = (db: D1Database, hook: (query: string) => Promise<unknown>) => {
  return new Proxy(db, {
    get: (target, key) =>
      key === "prepare"
        ? (query: string) =>
            new Proxy(target.prepare(query), {
              get: (statement, method) =>
                method === "bind"
                  ? (...values: ReadonlyArray<unknown>) =>
                      new Proxy(statement.bind(...values), {
                        get: (ready, read) =>
                          read === "all"
                            ? () => hook(query).then(() => ready.all())
                            : bound(ready, read),
                      })
                  : bound(statement, method),
            })
        : bound(target, key),
  });
};
it.effect(
  "a backup taken during writes holds every surviving row and no room without its document",
  () =>
    Effect.gen(function* () {
      yield* reset;
      const { workspace } = yield* seedSource;
      const db = env.DRILL_SOURCE;
      yield* Effect.promise(() =>
        db
          .prepare(
            "with recursive n(i) as (select 0 union all select i+1 from n where i<59) insert into user(id,name,email,emailVerified,createdAt,updatedAt) select printf('u%02d',i),'Person',printf('u%02d@example.test',i),1,?,? from n",
          )
          .bind(at, at)
          .run(),
      );
      // A document whose room already holds rows is created while the export runs.
      const late = yield* newId.document;
      const lateRevision = yield* newId.revision;
      yield* Effect.promise(() =>
        runInDurableObject(env.ROOMS.getByName(late), (_room, ctx) => {
          ctx.storage.sql.exec("insert into threads values('late','{}','open',null,null,?)", at);
        }),
      );
      let userPages = 0;
      let created = false;
      const busy = beforeRead(db, (query) => {
        if (String.includes('from "user"')(query) && ++userPages === 2)
          return db.prepare("delete from user where id='u00'").run();
        if (String.includes('from "usage"')(query) && !created) {
          created = true;
          return db
            .prepare("insert into documents values(?,?,?,?,?,?,?,?,?,?,?)")
            .bind(late, workspace, "Late", "private", "edit", lateRevision, null, 0, "user", at, at)
            .run();
        }
        return Promise.resolve();
      });
      const archive = yield* backupOf(make(busy, false));
      expect(created).toBe(true);
      const archived = Array.filter(
        rows(archive),
        String.startsWith('{"type":"d1","table":"user"'),
      );
      const surviving = yield* Effect.promise(() =>
        db.prepare("select id from user order by id").all<{ id: string }>(),
      );
      expect(
        Array.filter(
          surviving.results,
          ({ id }) => !Array.some(archived, String.includes('"id":"' + id + '"')),
        ),
      ).toEqual([]);
      expect(archive).not.toContain(late);
      const restored = yield* statusOf(make(env.DRILL_TARGET, true), archive);
      expect(restored).toBe(200);
    }),
);

it.effect("an archive uploaded in parts restores as one", () =>
  Effect.gen(function* () {
    yield* reset;
    const { doc } = yield* seedSource;
    const archive = yield* backupOf(make(env.DRILL_SOURCE, false));
    const target = make(env.DRILL_TARGET, true);
    const run = "7b0f3f3e-8f0a-4a52-9a43-1d2f3c4b5a69";
    const bytes = new TextEncoder().encode(archive);
    const middle = Math.floor(bytes.length / 2) + 1;
    const send = (method: string, path: string, body: Uint8Array | null) =>
      Effect.promise(() =>
        target.handler(
          new Request(origin + "/api/admin/restore/" + path, {
            method,
            body,
            headers: { authorization: "Bearer " + token },
          }),
        ),
      ).pipe(Effect.map((response) => response.status));
    const uploads = yield* Effect.all([
      send("PUT", run + "/0", bytes.slice(0, middle)),
      send("PUT", run + "/1", bytes.slice(middle)),
    ]);
    expect(uploads).toEqual([204, 204]);
    const missing = yield* send("POST", "0d6b2f43-3c55-4f0e-8e7f-0d1c2b3a4f5e?parts=1", null);
    expect(missing).toBe(400);
    const restored = yield* send("POST", run + "?parts=2", null);
    expect(restored).toBe(200);
    const comments = yield* roomRows(doc, "select body from comments");
    expect(comments).toEqual([{ body: "First." }]);
    const left = yield* Effect.promise(() => env.DRILL_BLOBS.list({ prefix: "admin-upload/" }));
    expect(left.objects).toEqual([]);
  }),
);

it.effect("a restore sweeps what a run killed a day earlier left behind", () =>
  Effect.gen(function* () {
    yield* reset;
    yield* seedSource;
    const stale = "0a5e8a0c-1f4b-4c2d-9e3f-4a5b6c7d8e9f";
    const db = env.DRILL_TARGET;
    yield* Effect.promise(() =>
      db.batch([
        db.prepare("insert into admin_restore_runs values(?,unixepoch()-2*86400)").bind(stale),
        db
          .prepare("insert into admin_restore_entries values(?,0,'doc_stale','room',null)")
          .bind(stale),
      ]),
    );
    yield* Effect.promise(() =>
      Promise.all([
        env.DRILL_BLOBS.put("admin-restore/" + stale + "/0", "private rows"),
        env.DRILL_BLOBS.put("admin-upload/" + stale + "/0", "private archive"),
      ]),
    );
    const archive = yield* backupOf(make(env.DRILL_SOURCE, false));
    const restored = yield* statusOf(make(env.DRILL_TARGET, true), archive);
    expect(restored).toBe(200);
    const left = yield* Effect.promise(() =>
      db.batch([
        db.prepare("select run from admin_restore_runs"),
        db.prepare("select run from admin_restore_entries"),
      ]),
    );
    expect(Array.map(left, (result) => result.results)).toEqual([[], []]);
    const objects = yield* Effect.promise(() =>
      Promise.all([
        env.DRILL_BLOBS.list({ prefix: "admin-restore/" }),
        env.DRILL_BLOBS.list({ prefix: "admin-upload/" }),
      ]),
    );
    expect(Array.flatMap(objects, (listed) => listed.objects)).toEqual([]);
  }),
);

it.effect("a restore refuses a destination where someone has already signed in", () =>
  Effect.gen(function* () {
    yield* reset;
    yield* seedSource;
    yield* Effect.promise(() =>
      env.DRILL_TARGET.prepare(
        "insert into user(id,name,email,emailVerified,createdAt,updatedAt) values(?,?,?,?,?,?)",
      )
        .bind("early", "Reader", "reader@example.test", 1, at, at)
        .run(),
    );
    const archive = yield* backupOf(make(env.DRILL_SOURCE, false));
    const refused = yield* statusOf(make(env.DRILL_TARGET, true), archive);
    expect(refused).toBe(409);
    // While a restore holds its claim, nobody can sign up.
    const db = env.DRILL_TARGET;
    yield* clear(db);
    yield* Effect.promise(() =>
      db
        .prepare(
          "insert into admin_restore_claim(singleton,digest,owner,expires,fresh) values(1,'digest','run',unixepoch()+600,1)",
        )
        .run(),
    );
    const signUp = yield* Effect.exit(
      Effect.tryPromise(() =>
        db
          .prepare(
            "insert into user(id,name,email,emailVerified,createdAt,updatedAt) values(?,?,?,?,?,?)",
          )
          .bind("during", "Reader", "during@example.test", 1, at, at)
          .run(),
      ),
    );
    expect(Exit.isFailure(signUp)).toBe(true);
  }),
);

/** The archive with its header's app version changed and its trailer recomputed to match. */
const withAppVersion = (archive: string, version: string) => {
  const lines = Array.filter(String.split(archive, "\n"), String.isNonEmpty);
  const body = Array.map(Array.dropRight(lines, 1), (line, index) =>
    index === 0
      ? String.replace(/"appVersion":"[^"]*"/, '"appVersion":"' + version + '"')(line)
      : line,
  );
  const sha = createHash("sha256")
    .update(Array.join(body, "\n") + "\n")
    .digest("hex");
  const trailer = String.replace(
    /"sha256":"[0-9a-f]+"/,
    '"sha256":"' + sha + '"',
  )(Option.getOrElse(Array.last(lines), () => ""));
  return Array.join(Array.append(body, trailer), "\n") + "\n";
};
it.effect("a restore refuses an archive from another app version and says which", () =>
  Effect.gen(function* () {
    yield* reset;
    yield* seedSource;
    const archive = yield* backupOf(make(env.DRILL_SOURCE, false));
    const other = withAppVersion(archive, "0.0.0-other");
    const response = yield* call(make(env.DRILL_TARGET, true), "restore", other);
    const message = yield* Effect.promise(() => response.text());
    expect(response.status).toBe(400);
    expect(message).toContain("0.0.0-other");
  }),
);

/** Tables a backup leaves out on purpose, and why. Every other table must be in `deploymentTables` or `roomTables`. */
const notBackedUp: Record<string, string> = {
  d1_migrations: "D1's record of applied migrations; the destination applies its own",
  session: "sessions are excluded: people sign in again after a restore",
  verification: "one-time codes expire and are excluded",
  deviceCode: "device sign-in codes are one-time codes and are excluded",
  invitation: "pending invitations are excluded and re-sent after recovery",
  workspace_invitations: "pending invitations are excluded and re-sent after recovery",
  document_invitations: "pending invitations are excluded and re-sent after recovery",
  public_search_config: "FTS5 keeps it for public_search, which is restored",
  public_search_content: "FTS5 keeps it for public_search, which is restored",
  public_search_data: "FTS5 keeps it for public_search, which is restored",
  public_search_docsize: "FTS5 keeps it for public_search, which is restored",
  public_search_idx: "FTS5 keeps it for public_search, which is restored",
  admin_restore_entries: "a restore's own staging",
  admin_restore_claim: "a restore's own lock",
  admin_restore_runs: "a restore's own runs",
  effect_sql_migrations: "the room's record of applied migrations; the room applies its own",
  admin_import: "the room's record of the import that filled it",
  admin_import_rows: "a room import's own staging",
  pending_blobs: "the room's journal of R2 bodies a save had not finished writing",
};
const known = (name: unknown) =>
  Array.contains(deploymentTables, name) ||
  Array.contains(roomTables, name) ||
  (Predicate.isString(name) && Record.has(notBackedUp, name));
it.effect("every D1 and room table is backed up or excluded for a stated reason", () =>
  Effect.gen(function* () {
    yield* reset;
    const user = "name not like 'sqlite\\_%' escape '\\' and name not like '\\_cf\\_%' escape '\\'";
    const d1 = yield* Effect.promise(() =>
      env.DRILL_TARGET.prepare(
        "select name from sqlite_master where type='table' and " + user + " order by name",
      ).all<{ name: string }>(),
    );
    const doc = yield* newId.document;
    const room = yield* roomRows(
      doc,
      "select name from sqlite_master where type='table' and " + user + " order by name",
    );
    expect(Array.filter(d1.results, ({ name }) => !known(name))).toEqual([]);
    expect(Array.filter(room, ({ name }) => !known(name))).toEqual([]);
  }),
);

it.effect("a backup fails when a revision body in R2 no longer matches its hash", () =>
  Effect.gen(function* () {
    yield* reset;
    const { doc, author } = yield* seedSource;
    const revision = yield* newId.revision;
    const markdown = String.repeat(600 * 1024)("b");
    const key = blobKey(doc, revision);
    const sha = createHash("sha256").update(markdown).digest("hex");
    yield* Effect.promise(() =>
      runInDurableObject(env.ROOMS.getByName(doc), (_room, ctx) => {
        ctx.storage.sql.exec(
          "insert into revisions values(?,?,?,?,?,?,?,?,?,?,?,?)",
          revision,
          "prd",
          2,
          null,
          doc,
          author,
          at,
          sha,
          null,
          null,
          key,
          markdown.length,
        );
      }),
    );
    yield* Effect.promise(() => env.BLOBS.put(key, String.replace(/^b/, "c")(markdown)));
    const backup = yield* Effect.exit(
      call(make(env.DRILL_SOURCE, false), "backup").pipe(
        Effect.flatMap((response) => Effect.tryPromise(() => response.text())),
      ),
    );
    const whole = Exit.match(backup, {
      onFailure: () => false,
      onSuccess: String.includes('{"type":"trailer"'),
    });
    expect(whole).toBe(false);
  }),
);

it.effect(
  "an archive part over the limit gets 413 before it is read whole and stores nothing",
  () =>
    Effect.gen(function* () {
      yield* reset;
      const limit = 64 * 1024 * 1024;
      const chunk = 1024 * 1024;
      const target = make(env.DRILL_TARGET, true);
      const run = "3c1d9b7e-5a4f-4e2d-8b6c-7f0e1d2c3b4a";
      /** A body twice the limit that counts how many chunks the route pulled from it. */
      const oversized = () => {
        const counted = { pulls: 0 };
        const body = new ReadableStream<Uint8Array>(
          {
            pull: (controller) => {
              counted.pulls++;
              if (counted.pulls * chunk > 2 * limit) controller.close();
              else controller.enqueue(new Uint8Array(chunk));
            },
          },
          { highWaterMark: 0 },
        );
        return { counted, body };
      };
      const put = (part: number, length: Option.Option<number>) =>
        Effect.gen(function* () {
          const { counted, body } = oversized();
          const response = yield* Effect.promise(() =>
            target.handler(
              new Request(origin + "/api/admin/restore/" + run + "/" + part, {
                method: "PUT",
                body,
                headers: Option.match(length, {
                  onNone: () => ({ authorization: "Bearer " + token }),
                  onSome: (bytes) => ({
                    authorization: "Bearer " + token,
                    "content-length": `${bytes}`,
                  }),
                }),
              }),
            ),
          );
          return { status: response.status, pulls: counted.pulls };
        });
      // A truthful length over the limit is refused before the body is read.
      const declared = yield* put(0, Option.some(2 * limit));
      expect(declared.status).toBe(413);
      expect(declared.pulls).toBeLessThanOrEqual(1);
      // Without a length, or with one smaller than the body, reading stops just past the limit.
      const undeclared = yield* put(1, Option.none());
      expect(undeclared.status).toBe(413);
      expect(undeclared.pulls).toBeLessThanOrEqual(limit / chunk + 2);
      const understated = yield* put(2, Option.some(1024));
      expect(understated.status).toBe(413);
      expect(understated.pulls).toBeLessThanOrEqual(2);
      const stored = yield* Effect.promise(() =>
        env.DRILL_BLOBS.list({ prefix: "admin-upload/" + run + "/" }),
      );
      expect(stored.objects).toEqual([]);
    }),
);
