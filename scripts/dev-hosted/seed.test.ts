import assert from "node:assert/strict";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import {
  Array,
  Effect,
  FileSystem,
  Option,
  Order,
  Path,
  Record,
  Schema,
  String,
  Struct,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { authOf, callbackOf } from "./env-file.ts";
import {
  INVITATION_SUBJECT,
  MailNeverPrinted,
  type Mailbox,
  PEOPLE,
  peopleBlock,
  printedLink,
  recordSeeded,
  SEEDED_FILE,
  seed,
  SeedFailed,
  Seeded,
  SIGN_IN_SUBJECT,
  wipedUnlessSeeded,
} from "./seed.ts";

const LINK = "http://localhost:4460/api/auth/magic-link/verify?token=abc123&callbackURL=%2F";

/** What the Worker prints in front of a line, and what the command adds in front of that. */
const PREFIXES = ["", "[worker] ", "[worker] [18:14:53.654] INFO: [Hosted] "];

await test("a printed mail line gives its link, with whatever the command printed in front", () => {
  Array.forEach(PREFIXES, (prefix) => {
    const line = `${prefix}mail to ${PEOPLE.member} · ${SIGN_IN_SUBJECT} · ${LINK}`;
    assert.deepEqual(printedLink(line, PEOPLE.member, SIGN_IN_SUBJECT), Option.some(LINK));
  });
});

await test("a line to another address, or with another subject, or with no link, gives nothing", () => {
  const line = `mail to ${PEOPLE.member} · ${INVITATION_SUBJECT} · ${LINK}`;
  assert.deepEqual(printedLink(line, PEOPLE.guest, INVITATION_SUBJECT), Option.none());
  assert.deepEqual(printedLink(line, PEOPLE.member, SIGN_IN_SUBJECT), Option.none());
  assert.deepEqual(
    printedLink(`mail to ${PEOPLE.member} · ${SIGN_IN_SUBJECT}`, PEOPLE.member, SIGN_IN_SUBJECT),
    Option.none(),
  );
  // A dot in an address is not a wildcard.
  assert.deepEqual(
    printedLink(
      `mail to memberXprddd.test · ${SIGN_IN_SUBJECT} · ${LINK}`,
      PEOPLE.member,
      SIGN_IN_SUBJECT,
    ),
    Option.none(),
  );
});

const seeded: Seeded = Schema.decodeSync(Seeded)({
  ...PEOPLE,
  workspace: "w_abcdefghijkl",
  roadmap: "doc_abcdefghijkl",
  launchPlan: "doc_lkjihgfedcba",
});

/** Runs an effect that needs a file system, in a scope that removes what it made. */
const withFiles = <A, E>(
  body: (
    dataDir: string,
    fs: FileSystem.FileSystem,
    path: Path.Path,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dataDir = yield* fs.makeTempDirectoryScoped({ prefix: "prddd-seed-" });
      return yield* body(dataDir, fs, path);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

/** A data directory as a stack leaves it: a database, a room's SQLite, the bucket and the claim. */
const populated = (dataDir: string, fs: FileSystem.FileSystem, path: Path.Path) =>
  Effect.gen(function* () {
    yield* fs.makeDirectory(path.join(dataDir, "d1/nested"), { recursive: true });
    yield* fs.writeFileString(path.join(dataDir, "d1/nested/db.sqlite"), "rows");
    yield* fs.writeFileString(path.join(dataDir, "bucket"), "blobs");
    yield* fs.writeFileString(path.join(dataDir, "running.json"), "{}");
  });

const names = (dataDir: string, fs: FileSystem.FileSystem) =>
  Effect.map(fs.readDirectory(dataDir), Array.sortBy(Order.String));

await test("a data directory with no seed record is wiped, but for the running claim", async () => {
  const left = await withFiles((dataDir, fs, path) =>
    Effect.gen(function* () {
      yield* populated(dataDir, fs, path);
      const kept = yield* wipedUnlessSeeded(dataDir, false);
      assert.deepEqual(kept, Option.none());
      return yield* names(dataDir, fs);
    }),
  );
  assert.deepEqual(left, ["running.json"]);
});

await test("a data directory with a seed record is kept whole, and the record read", async () => {
  const { kept, left } = await withFiles((dataDir, fs, path) =>
    Effect.gen(function* () {
      yield* populated(dataDir, fs, path);
      yield* recordSeeded(dataDir, seeded);
      const found = yield* wipedUnlessSeeded(dataDir, false);
      return { kept: found, left: yield* names(dataDir, fs) };
    }),
  );
  assert.deepEqual(kept, Option.some(seeded));
  assert.deepEqual(left, ["bucket", "d1", "running.json", SEEDED_FILE]);
});

await test("a reset wipes a seeded data directory too, the record with it", async () => {
  const { kept, left } = await withFiles((dataDir, fs, path) =>
    Effect.gen(function* () {
      yield* populated(dataDir, fs, path);
      yield* recordSeeded(dataDir, seeded);
      const found = yield* wipedUnlessSeeded(dataDir, true);
      return { kept: found, left: yield* names(dataDir, fs) };
    }),
  );
  assert.deepEqual(kept, Option.none());
  assert.deepEqual(left, ["running.json"]);
});

await test("a wipe that stops midway has already dropped the seed record", async () => {
  const left = await withFiles((dataDir, fs, path) =>
    Effect.gen(function* () {
      yield* populated(dataDir, fs, path);
      yield* recordSeeded(dataDir, seeded);
      // Every removal but the record's fails, as a wipe interrupted at its first step would.
      const failing = Struct.assign(fs, {
        remove: (target: string, options?: Parameters<FileSystem.FileSystem["remove"]>[1]) =>
          String.endsWith(SEEDED_FILE)(target)
            ? fs.remove(target, options)
            : Effect.die("interrupted"),
      });
      yield* Effect.exit(
        wipedUnlessSeeded(dataDir, true).pipe(
          Effect.provideService(FileSystem.FileSystem, failing),
        ),
      );
      const kept = yield* wipedUnlessSeeded(dataDir, false);
      assert.deepEqual(kept, Option.none());
      return yield* names(dataDir, fs);
    }),
  );
  assert.deepEqual(left, ["running.json"]);
});

await test("a seed record that cannot be read counts as no record", async () => {
  const left = await withFiles((dataDir, fs, path) =>
    Effect.gen(function* () {
      yield* populated(dataDir, fs, path);
      yield* fs.writeFileString(path.join(dataDir, SEEDED_FILE), "{ half a recor");
      const kept = yield* wipedUnlessSeeded(dataDir, false);
      assert.deepEqual(kept, Option.none());
      return yield* names(dataDir, fs);
    }),
  );
  assert.deepEqual(left, ["running.json"]);
});

await test("the command prints each seeded address from the record", () => {
  const lines = peopleBlock(seeded);
  Array.forEach(Record.values(PEOPLE), (address) => {
    assert.ok(Array.some(lines, String.endsWith(address)));
  });
});

await test("a failed step is reported with its name and what the API said", async () => {
  const refusing = HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(
          JSON.stringify({ code: "invalid-input", message: "That address is not allowed." }),
          {
            status: 400,
            headers: { "content-type": "application/json" },
          },
        ),
      ),
    ),
  );
  // The mailbox runs the request that asks for the link, as the command's does.
  const mailbox: Mailbox = {
    linkAfter: (email, subject, send) =>
      Effect.andThen(send, Effect.fail(new MailNeverPrinted({ email, subject }))),
  };
  const error = await Effect.runPromise(
    seed({ origin: "http://localhost:4460", mailbox }).pipe(
      Effect.provideService(HttpClient.HttpClient, refusing),
      Effect.flip,
    ),
  );
  assert.ok(Schema.is(SeedFailed)(error));
  if (Schema.is(SeedFailed)(error)) {
    assert.equal(error.step, "the owner signs in");
    assert.match(error.reason, /400/u);
    assert.match(error.reason, /That address is not allowed\./u);
  }
});

await test("a mail that never comes fails the step that waited for it", () => {
  const error = new MailNeverPrinted({ email: PEOPLE.guest, subject: INVITATION_SUBJECT });
  assert.equal(error.message, `no "${INVITATION_SUBJECT}" mail to ${PEOPLE.guest} was printed`);
});

const authFrom = (...lines: ReadonlyArray<string>) =>
  Effect.runSync(authOf(Option.some(Array.join(lines, "\n"))));

/** A provider's two names, made as the env file makes them. */
const namesOf = (provider: string) =>
  [`${provider}_CLIENT_ID`, `${provider}_CLIENT_SECRET`] as const;
const [GITHUB_ID, GITHUB_SECRET] = namesOf("GITHUB");
const [GOOGLE_ID, GOOGLE_SECRET] = namesOf("GOOGLE");

await test("with no env file, no provider is on", () => {
  const auth = Effect.runSync(authOf(Option.none()));
  assert.deepEqual(auth, { providers: [], credentials: {} });
});

await test("GitHub is on only with both of its values set to something", () => {
  const off = [
    [`${GITHUB_ID}=abc`],
    [`${GITHUB_SECRET}=abc`],
    [`${GITHUB_ID}=`, `${GITHUB_SECRET}=s`],
    [`${GITHUB_ID}=abc`, `${GITHUB_SECRET}="   "`],
    [`${GITHUB_ID}=abc`, `${GITHUB_SECRET}= # nothing yet`],
  ];
  Array.forEach(off, (lines) => assert.deepEqual(authFrom(...lines).providers, []));
  const both = authFrom(`${GITHUB_ID}=abc`, `${GITHUB_SECRET}='def' # my local app`);
  assert.deepEqual(both.providers, ["github"]);
  assert.deepEqual(both.credentials, { [GITHUB_ID]: "abc", [GITHUB_SECRET]: "def" });
});

await test("both providers turn on in the order of the screen, and other lines are ignored", () => {
  const auth = authFrom(
    "# a comment",
    "CLOUDFLARE_API_TOKEN=do-not-read",
    `export ${GOOGLE_ID}=g`,
    `${GOOGLE_SECRET}="h"`,
    `${GITHUB_ID}=a`,
    `${GITHUB_SECRET}=b`,
  );
  assert.deepEqual(auth.providers, ["github", "google"]);
  assert.equal(auth.credentials[GOOGLE_SECRET], "h");
  assert.equal("CLOUDFLARE_API_TOKEN" in auth.credentials, false);
});

await test("the callback is the origin's Better Auth route", () => {
  assert.equal(
    callbackOf("http://localhost:4460", "github"),
    "http://localhost:4460/api/auth/callback/github",
  );
});
