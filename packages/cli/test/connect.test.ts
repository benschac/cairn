import { createHash } from "node:crypto";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { safeRemote } from "@prddd/contract";
import {
  Array,
  ConfigProvider,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Record,
  Result,
  Redacted,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { connect, hostedTransport } from "../src/commands/connect.ts";
import {
  agentCredential,
  credentialsFor,
  saveCredential,
  syncIdentity,
} from "../src/credentials.ts";
import { documentAddress } from "../src/hosted-client.ts";
import { MainCheckout } from "../src/main-checkout.ts";

it.effect(
  "accepts a hosted document URL and rejects credential-bearing or insecure addresses",
  () =>
    Effect.gen(function* () {
      const route = "/w/w_123456789012/d/doc_abcdefgh1234-my-prd";
      const doc = yield* documentAddress("https://prddd.example" + route);
      expect(doc).toEqual({
        origin: "https://prddd.example",
        workspaceId: "w_123456789012",
        documentId: "doc_abcdefgh1234",
      });
      const bad = yield* Effect.result(
        documentAddress("https://person:password@prddd.example" + route),
      );
      expect(Result.isFailure(bad)).toBe(true);
      const plain = yield* Effect.flip(documentAddress("http://example.com" + route));
      expect(plain.message).toContain("http scheme");
      expect(plain.message).toContain("example.com");
      const local = yield* Effect.forEach(
        ["http://localhost:4460", "http://127.0.0.1:4461"],
        (base) => documentAddress(base + route),
      );
      expect(Array.map(local, (found) => found.origin)).toEqual([
        "http://localhost:4460",
        "http://127.0.0.1:4461",
      ]);
      expect(safeRemote("https://name:password@example.com/team/repo.git?token=test")).toBe(
        "https://example.com/team/repo.git",
      );
      expect(safeRemote("https://example.com/team/repo.git")).toBe(
        "https://example.com/team/repo.git",
      );
      expect(safeRemote("/home/private/repo")).toBeNull();
      expect(safeRemote("C:/Users/alice/repos/secret-project")).toBeNull();
      expect(safeRemote("git@github.com:team/repo.git")).toBe("ssh://github.com/team/repo.git");
      expect(safeRemote("git@x:team/repo.git")).toBe("ssh://x/team/repo.git");
      expect(safeRemote("x:team/repo.git")).toBeNull();
    }),
);
it.live(
  "serializes concurrent credentials into a 0600 machine file and honors the environment override",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const origin = "https://example.com";
        yield* Effect.all(
          [
            saveCredential(origin, Redacted.make("person")),
            saveCredential(origin, Redacted.make("agent"), { name: "ci", document: documentId }),
          ],
          { concurrency: 2 },
        );
        const saved = yield* credentialsFor(origin);
        expect(saved.session === null ? null : Redacted.value(saved.session)).toBe("person");
        expect(
          Redacted.value(Option.getOrThrow(Record.get(saved.agents, documentId + "/ci"))),
        ).toBe("agent");
        const fromEnv = yield* agentCredential(origin, documentId, "ci");
        expect(Redacted.value(Option.getOrThrow(fromEnv))).toBe("override");
        const other = yield* Effect.result(
          agentCredential("https://untrusted.example", documentId, "ci"),
        );
        expect(Result.isFailure(other)).toBe(true);
        const stat = yield* fs.stat(path.join(home, ".config", "cairn", "credentials.json"));
        expect(stat.mode & 0o777).toBe(0o600);
      }).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnvRecord({
              HOME: home,
              PRDDD_AGENT_TOKEN: "override",
              PRDDD_AGENT_ORIGIN: "https://example.com",
            }),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const origin = "https://prddd.example";
const documentId = "doc_abcdefgh1234";
const address = origin + "/w/w_123456789012/d/" + documentId;
const hosted = "# Launch plan\n";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const revision = {
  author: { name: "Ada", principal: { kind: "user", userId: "u_ada" } },
  at: "2026-11-02T10:00:00.000Z",
  bytes: Buffer.byteLength(hosted),
  documentId,
  hash: sha256(hosted),
  id: "rev_aaaaaaaaaaaa",
  kind: "prd",
  markdown: hosted,
  number: 1,
  parent: null,
  restoredFrom: null,
};
const view = {
  access: "edit",
  createdAt: "2026-11-02T10:00:00.000Z",
  createdBy: "u_ada",
  current: { prd: revision.id, spec: null },
  hasPlan: false,
  id: documentId,
  markdown: hosted,
  memberAccess: "edit",
  title: "Launch plan",
  updatedAt: "2026-11-02T10:00:00.000Z",
  visibility: "private",
  workspaceId: "w_123456789012",
};
/** The hosted API's answers to connect: a session other than `session` is signed out. */
const hostedApi =
  (session: string, calls: Array<string>): typeof globalThis.fetch =>
  async (input, init) => {
    const request = new Request(input, init);
    const route = request.method + " " + new URL(request.url).pathname;
    calls.push(route);
    if (route === "POST /api/auth/device/code")
      return Response.json({
        device_code: "device",
        user_code: "ABCD-EFGH",
        verification_uri: "/device",
        expires_in: 60,
        interval: 1,
      });
    if (route === "POST /api/auth/device/token") return Response.json({ access_token: session });
    if (request.headers.get("authorization") !== "Bearer " + session)
      return Response.json({ code: "unauthenticated", message: "Sign in first." }, { status: 401 });
    if (route === "GET /api/documents/" + documentId) return Response.json(view);
    if (route === "GET /api/documents/" + documentId + "/revisions/" + revision.id)
      return Response.json(revision);
    if (route === "POST /api/documents/" + documentId + "/connection")
      return new Response(null, { status: 204 });
    return Response.json({ code: "not-found", message: route }, { status: 404 });
  };
const inRepo = (home: string, root: string, fetch: typeof globalThis.fetch) =>
  Layer.mergeAll(
    MainCheckout.fixed(root),
    Layer.succeed(FetchHttpClient.Fetch, fetch),
    ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: home })),
  );

it.effect(
  "connect refuses a local prd.md that differs from the hosted revision and writes no connect.json",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const root = yield* fs.makeTempDirectoryScoped();
      const prd = path.join(root, ".cairn", "prd.md");
      const manifest = path.join(root, ".cairn", "connect.json");
      yield* fs.makeDirectory(path.join(root, ".cairn"));
      yield* fs.writeFileString(prd, "# My own draft\n");
      const calls: Array<string> = [];
      const run = connect(address).pipe(
        hostedTransport,
        Effect.provide(inRepo(home, root, hostedApi("person", calls))),
      );
      yield* saveCredential(origin, Redacted.make("person")).pipe(
        Effect.provide(inRepo(home, root, hostedApi("person", calls))),
      );
      const refused = yield* Effect.exit(run);
      expect(Exit.isFailure(refused)).toBe(true);
      const written = yield* fs.exists(manifest);
      expect(written).toBe(false);
      const kept = yield* fs.readFileString(prd);
      expect(kept).toBe("# My own draft\n");
      expect(calls).not.toContain("POST /api/documents/" + documentId + "/connection");
      yield* fs.writeFileString(prd, hosted);
      const connected = yield* run;
      expect(connected.prd).toEqual({ revision: revision.id, hash: sha256(hosted) });
      const recorded = yield* fs.exists(manifest);
      expect(recorded).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("connect signs in again with the device code when the stored session is refused", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const root = yield* fs.makeTempDirectoryScoped();
    const calls: Array<string> = [];
    const repo = inRepo(home, root, hostedApi("fresh", calls));
    yield* saveCredential(origin, Redacted.make("expired")).pipe(Effect.provide(repo));
    const connected = yield* connect(address).pipe(hostedTransport, Effect.provide(repo));
    expect(connected.documentId).toBe(documentId);
    expect(calls).toContain("POST /api/auth/device/token");
    const saved = yield* credentialsFor(origin).pipe(Effect.provide(repo));
    expect(saved.session === null ? null : Redacted.value(saved.session)).toBe("fresh");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "connect signs in against a local origin and keeps its session apart from another port",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const root = yield* fs.makeTempDirectoryScoped();
      const local = "http://localhost:4460";
      const sibling = "http://localhost:4461";
      const calls: Array<string> = [];
      const repo = inRepo(home, root, hostedApi("local-session", calls));
      const connected = yield* connect(local + "/w/w_123456789012/d/" + documentId).pipe(
        hostedTransport,
        Effect.provide(repo),
      );
      expect(connected.origin).toBe(local);
      expect(calls).toContain("POST /api/auth/device/token");
      const saved = yield* credentialsFor(local).pipe(Effect.provide(repo));
      expect(saved.session === null ? null : Redacted.value(saved.session)).toBe("local-session");
      const other = yield* credentialsFor(sibling).pipe(Effect.provide(repo));
      expect(other.session).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const env = (record: Record<string, string>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(record)));
/** A save while `.config/cairn/credentials.json.lock` already holds `owner`, last modified in 1970. */
const saveBehindLock = (owner: { readonly pid: number; readonly token: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(home, ".config", "cairn");
    const lock = path.join(directory, "credentials.json.lock");
    const held = `{"pid":${owner.pid},"birth":null,"origin":null,"token":"${owner.token}"}`;
    yield* fs.makeDirectory(directory, { recursive: true });
    yield* fs.writeFileString(lock, held);
    yield* fs.utimes(lock, 0, 0);
    const saved = yield* Effect.result(
      Effect.gen(function* () {
        yield* saveCredential(origin, Redacted.make("person"));
        return yield* credentialsFor(origin);
      }).pipe(env({ HOME: home })),
    );
    const after = yield* fs
      .readFileString(lock)
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)));
    return { saved, held, after };
  });

it.live("a lock file left by a process that died does not block saving a credential", () =>
  Effect.gen(function* () {
    const { saved, after } = yield* saveBehindLock({ pid: 2147483647, token: "dead" });
    const session = Result.map(saved, (credentials) =>
      credentials.session === null ? null : Redacted.value(credentials.session),
    );
    expect(session).toEqual(Result.succeed("person"));
    expect(after).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a lock held by a live process is not taken however old it is", () =>
  Effect.gen(function* () {
    const { saved, held, after } = yield* saveBehindLock({ pid: process.pid, token: "live" });
    expect(Result.isFailure(saved)).toBe(true);
    expect(after).toBe(held);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("agents of the same name for two PRDs on one origin keep their own tokens", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const tokens = yield* Effect.gen(function* () {
      yield* saveCredential(origin, Redacted.make("token-a"), {
        name: "ci",
        document: "doc_aaaaaaaaaaaa",
      });
      yield* saveCredential(origin, Redacted.make("token-b"), {
        name: "ci",
        document: "doc_bbbbbbbbbbbb",
      });
      return yield* Effect.forEach(["doc_aaaaaaaaaaaa", "doc_bbbbbbbbbbbb"], (document) =>
        syncIdentity(origin, document),
      );
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: home }))));
    expect(
      Array.map(tokens, (identity) =>
        identity === null ? null : [identity.kind, Redacted.value(identity.token)],
      ),
    ).toEqual([
      ["agent", "token-a"],
      ["agent", "token-b"],
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("PRDDD_AGENT_TOKEN is refused without PRDDD_AGENT_ORIGIN naming the origin", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    yield* saveCredential(origin, Redacted.make("stored"), {
      name: "agent",
      document: documentId,
    }).pipe(env({ HOME: home }));
    const unbound = yield* Effect.result(
      agentCredential(origin, documentId, "agent").pipe(
        env({ HOME: home, PRDDD_AGENT_TOKEN: "from-b" }),
      ),
    );
    expect(Result.isFailure(unbound)).toBe(true);
    const bound = yield* agentCredential(origin, documentId, "agent").pipe(
      env({ HOME: home, PRDDD_AGENT_TOKEN: "from-a", PRDDD_AGENT_ORIGIN: origin }),
    );
    expect(Option.map(bound, Redacted.value)).toEqual(Option.some("from-a"));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
