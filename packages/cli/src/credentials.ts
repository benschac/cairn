import { homedir, platform } from "node:os";
import {
  Array,
  Clock,
  Config,
  Effect,
  FileSystem,
  Option,
  Predicate,
  Path,
  Record,
  Redacted,
  Schedule,
  Schema,
} from "effect";

const Secret = Schema.RedactedFromValue(Schema.NonEmptyString);
const OriginCredentials = Schema.Struct({
  session: Schema.NullOr(Secret),
  agents: Schema.Record(Schema.String, Secret),
  active: Schema.Record(Schema.String, Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({})),
  ),
});
type OriginCredentials = typeof OriginCredentials.Type;
const Credentials = Schema.fromJsonString(Schema.Record(Schema.String, OriginCredentials), {
  space: 2,
});
const empty: OriginCredentials = { session: null, agents: {}, active: {} };
const location = Effect.gen(function* () {
  const path = yield* Path.Path;
  const base = yield* platform() === "win32"
    ? Config.String("APPDATA")
    : Config.String("HOME").pipe(Config.withDefault(homedir()));
  const configDir = platform() === "win32" ? base : path.join(base, ".config");
  return path.join(configDir, "cairn", "credentials.json");
});
class InvalidCredentials extends Schema.TaggedError<InvalidCredentials>()("InvalidCredentials", {
  message: Schema.String,
}) {}
const read = Effect.fn("credentials.read")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(
    Effect.flatMap((text) =>
      Schema.decodeEffect(Credentials)(text).pipe(
        Effect.mapError(
          () =>
            new InvalidCredentials({ message: "The stored Cairn credentials file is invalid." }),
        ),
      ),
    ),
    Effect.catchReason("PlatformError", "NotFound", () =>
      Effect.succeed<typeof Credentials.Type>({}),
    ),
  );
});
export const credentialsFor = Effect.fn("credentials.forOrigin")(function* (origin: string) {
  const file = yield* location;
  const entries = yield* read(file);
  return Option.getOrElse(Record.get(entries, origin), () => empty);
});
const staleLockMillis = 2000;
/** Agent tokens are scoped to one PRD, so two PRDs on one origin may each have an agent of the same name. */
const agentKey = (document: string, name: string) => document + "/" + name;
/** Serialize read-modify-replace across CLI processes and publish only a complete 0600 file. */
export const saveCredential = Effect.fn("credentials.save")(function* (
  origin: string,
  token: Redacted.Redacted,
  agent?: { readonly name: string; readonly document: string },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* location;
  const directory = path.dirname(file);
  yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
  const lock = file + ".lock";
  // A holder keeps the lock for one small read and rename, so an older lock was left by a process that died.
  const breakStale = Effect.gen(function* () {
    const info = yield* fs.stat(lock);
    const now = yield* Clock.currentTimeMillis;
    if (Option.exists(info.mtime, (at) => now - at.getTime() > staleLockMillis))
      yield* fs.remove(lock);
  }).pipe(Effect.ignore);
  const acquire = fs.writeFileString(lock, "", { flag: "wx", mode: 0o600 }).pipe(
    Effect.tapError((e) =>
      Predicate.isTagged(e.reason, "AlreadyExists") ? breakStale : Effect.void,
    ),
    Effect.retry({
      while: (e) => Predicate.isTagged(e.reason, "AlreadyExists"),
      times: 50,
      schedule: Schedule.spaced("100 millis"),
    }),
  );
  yield* Effect.acquireRelease(acquire, () => fs.remove(lock).pipe(Effect.orDie));
  const entries = yield* read(file);
  const old = Option.getOrElse(Record.get(entries, origin), () => empty);
  const next =
    agent === undefined
      ? { ...old, session: token }
      : {
          ...old,
          agents: Record.set(old.agents, agentKey(agent.document, agent.name), token),
          active: Record.set(old.active, agent.document, agent.name),
        };
  const text = yield* Schema.encodeEffect(Credentials)(Record.set(entries, origin, next));
  const temp = yield* fs.makeTempFileScoped({ directory, prefix: ".credential-" });
  yield* fs.chmod(temp, 0o600);
  yield* fs.writeFileString(temp, text + "\n");
  yield* fs.rename(temp, file);
}, Effect.scoped);

export const agentCredential = Effect.fn("credentials.agent")(function* (
  origin: string,
  document: string,
  name: string,
) {
  const override = yield* Config.option(Config.Redacted("CAIRN_AGENT_TOKEN"));
  if (Option.isNone(override)) {
    const credentials = yield* credentialsFor(origin);
    return Record.get(credentials.agents, agentKey(document, name));
  }
  const explicit = yield* Config.option(Config.String("CAIRN_AGENT_ORIGIN"));
  const file = yield* location;
  const entries = yield* read(file);
  const origins = Array.filter(Record.keys(entries), (key) =>
    Record.has(entries[key]?.agents ?? {}, agentKey(document, name)),
  );
  const bound = Option.getOrElse(explicit, () =>
    Array.length(origins) === 1 ? Array.getUnsafe(origins, 0) : "",
  );
  if (bound !== origin)
    return yield* new InvalidCredentials({
      message: "Set CAIRN_AGENT_ORIGIN to the trusted origin for CAIRN_AGENT_TOKEN.",
    });
  return override;
});

export const syncIdentity = Effect.fn("credentials.syncIdentity")(function* (
  origin: string,
  document: string,
) {
  const credentials = yield* credentialsFor(origin);
  const agent = Option.getOrElse(Record.get(credentials.active, document), () => "agent");
  const token = yield* agentCredential(origin, document, agent);
  return Option.isSome(token)
    ? { kind: "agent" as const, name: agent, token: token.value }
    : credentials.session === null
      ? null
      : { kind: "user" as const, token: credentials.session };
});
