import { createHash } from "node:crypto";
import { ConnectionJson, safeRemote, type Connection } from "@prddd/contract";
import { AgentScope, NotFound, Unauthenticated, type RevisionBody } from "@prddd/contract/hosted";
import {
  Array,
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Redacted,
  Schema,
  Stream,
  String,
} from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { createFile } from "../atomic-write.ts";
import { credentialsFor, saveCredential } from "../credentials.ts";
import { apiFor, ConnectError, documentAddress, signInDevice } from "../hosted-client.ts";
import { connectedRepo } from "../connect-files.ts";
import { syncOnce, syncWatch } from "../connect-sync.ts";
import { layer as gitLayer } from "../git-live.ts";
import { MainCheckout } from "../main-checkout.ts";

const remoteAt = Effect.fn("connect.remoteAt")(function* (root: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make("git", ["remote", "get-url", "origin"], { cwd: root }),
  );
  const [code, remote] = yield* Effect.all(
    [child.exitCode, Stream.mkString(Stream.decodeText(child.stdout))],
    { concurrency: "unbounded" },
  );
  return code === 0 ? safeRemote(String.trim(remote)) : null;
}, Effect.scoped);
type PersonApi = Effect.Success<ReturnType<typeof apiFor>>;
/**
 * The person's API and the answer to its first call. With no stored session, or one the origin
 * refuses (expired or revoked), it signs in with the device code, stores the token and asks once more.
 */
const asPerson = <A, E, R>(origin: string, first: (api: PersonApi) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const ask = Effect.fnUntraced(function* (token: Redacted.Redacted) {
      const api = yield* apiFor(origin, token);
      const value = yield* first(api);
      return { api, value };
    });
    const signIn = signInDevice(origin).pipe(
      Effect.tap((token) => saveCredential(origin, token)),
      Effect.flatMap(ask),
    );
    const { session } = yield* credentialsFor(origin);
    if (session === null) return yield* signIn;
    return yield* ask(session).pipe(Effect.catchIf(Schema.is(Unauthenticated), () => signIn));
  });

/** A local document that exists must be the hosted revision's bytes, or a later sync would save it over the hosted one. */
const sameAsHosted = Effect.fn("connect.sameAsHosted")(function* (
  file: string,
  revision: RevisionBody,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const label = revision.kind === "prd" ? "PRD" : "spec";
  yield* fs.readFile(file).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
    Effect.filterOrFail(
      (local) =>
        !Option.exists(
          local,
          (bytes) => createHash("sha256").update(bytes).digest("hex") !== revision.hash,
        ),
      () =>
        new ConnectError({
          message: `.cairn/${path.basename(file)} differs from the hosted ${label}. Move it out of .cairn/ or replace it with the hosted text, then run prd connect again.`,
        }),
    ),
  );
});

/** Publish a local mapping only after the hosted revision and workspace have been verified. */
export const connect = Effect.fn("connect")(function* (address: string) {
  const { origin, workspaceId, documentId } = yield* documentAddress(address);
  const { root, directory, file, existing } = yield* connectedRepo;
  if (
    Option.exists(
      existing,
      (c) => c.origin !== origin || c.documentId !== documentId || c.workspaceId !== workspaceId,
    )
  )
    return yield* new ConnectError({ message: "This repository is connected to a different PRD." });
  const params = { id: documentId };
  const { api, value: doc } = yield* asPerson(origin, (client) =>
    client.documents.read({ params }),
  );
  if (doc.workspaceId !== workspaceId)
    return yield* new NotFound({ message: "This PRD is not available to you." });
  const remoteUrl = yield* remoteAt(root);
  const record = api.connections.record({ params, payload: { remoteUrl } });
  if (Option.isSome(existing)) return yield* Effect.as(record, existing.value);
  const prd = yield* api.revisions.read({ params: { ...params, rev: doc.current.prd } });
  const spec =
    doc.current.spec === null
      ? null
      : yield* api.revisions.read({ params: { ...params, rev: doc.current.spec } });
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  yield* sameAsHosted(path.join(directory, "prd.md"), prd);
  if (spec !== null) yield* sameAsHosted(path.join(directory, "spec.md"), spec);
  yield* record;
  const manifest: Connection = {
    version: 1,
    origin,
    workspaceId,
    documentId,
    prd: { revision: prd.id, hash: prd.hash },
    spec: spec === null ? null : { revision: spec.id, hash: spec.hash },
    approvalsSeen: [],
  };
  yield* fs.makeDirectory(directory, { recursive: true });
  const seed = (name: string, markdown: string) =>
    createFile(path.join(directory, name), markdown).pipe(
      Effect.catchTag("FileAlreadyExists", () => Effect.void),
    );
  yield* seed("prd.md", prd.markdown);
  if (spec !== null) yield* seed("spec.md", spec.markdown);
  const text = yield* Schema.encodeEffect(ConnectionJson)(manifest);
  yield* createFile(file, text + "\n");
  return manifest;
});
export const connectAgent = Effect.fn("connect.agent")(function* (name: string, actions: string) {
  const { existing } = yield* connectedRepo;
  if (Option.isNone(existing))
    return yield* new ConnectError({
      message: "Run prd connect <address> in this repository first.",
    });
  const { origin, workspaceId, documentId } = existing.value;
  const requested = yield* Schema.decodeUnknownEffect(AgentScope.fields.actions)(
    Array.dedupe(String.split(actions, ",")),
  );
  const { value: result } = yield* asPerson(origin, (client) =>
    client.agents.create({
      params: { id: workspaceId },
      payload: { name, scope: { actions: requested, documents: [documentId] } },
    }),
  );
  yield* saveCredential(origin, Redacted.make(result.token), { name, document: documentId });
  return yield* Console.log(`Stored agent ${name} for ${documentId}.`);
});
export const hostedTransport = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.catchIf(Schema.is(NotFound), () =>
      Effect.fail(new ConnectError({ message: "This PRD is not available to you." })),
    ),
  );
/** The git of the main checkout, which the plan step's trace reads. */
const withGit = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(
      Layer.unwrap(
        Effect.gen(function* () {
          const root = yield* (yield* MainCheckout).root;
          return gitLayer(root);
        }),
      ),
    ),
  );
const syncCommand = Command.make(
  "sync",
  {
    watch: Flag.Boolean("watch").pipe(
      Flag.withDescription("Sync again whenever .cairn/ changes, one second after the last change"),
    ),
  },
  ({ watch }) => hostedTransport(withGit(watch ? syncWatch : Effect.asVoid(syncOnce()))),
).pipe(
  Command.withDescription("Sync documents, events, the plan and approvals with the hosted PRD"),
);
const agentCommand = Command.make(
  "agent",
  {
    name: Argument.String("name"),
    actions: Flag.String("actions").pipe(Flag.withDefault("progress,comment")),
  },
  ({ name, actions }) => hostedTransport(connectAgent(name, actions)),
).pipe(Command.withDescription("Create and store a scoped agent credential"));
export const connectCommand = Command.make(
  "connect",
  { address: Argument.String("address").pipe(Argument.optional) },
  ({ address }) =>
    hostedTransport(
      Option.match(address, {
        onNone: () =>
          Effect.fail(
            new ConnectError({ message: "Copy the PRD address from the hosted viewer." }),
          ),
        onSome: (value) =>
          connect(value).pipe(
            Effect.andThen((c) => Console.log(`Connected to ${c.documentId}.`)),
            Effect.andThen(syncOnce()),
            Effect.asVoid,
            withGit,
          ),
      }),
    ),
).pipe(
  Command.withSubcommands([agentCommand, syncCommand]),
  Command.withDescription("Connect this repository to a hosted PRD"),
);
