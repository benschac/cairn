import { Buffer } from "node:buffer";
import { SessionId, TaskId } from "@prddd/contract";
import {
  Array,
  Console,
  Effect,
  FileSystem,
  Option,
  Record,
  Schema,
  Stdio,
  Stream,
  String,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Flag } from "effect/cli";
import { Redactor } from "../redactor.ts";
import { TraceStore } from "../trace-store.ts";

class SessionInputError extends Schema.TaggedError<
  SessionInputError,
  { readonly brand: unique symbol }
>()("SessionInputError", {}) {
  override get message() {
    return "Session input on stdin must be UTF-8 JSONL without a byte-order mark.";
  }
}

const put = Command.make(
  "put",
  {
    usage: Flag.String("usage").pipe(
      Flag.withDescription("Redact and store the raw provider usage report from this file"),
      Flag.optional,
    ),
    task: Flag.String("task").pipe(
      Flag.withSchema(TaskId),
      Flag.withDescription("The task that produced this session"),
    ),
    id: Flag.String("id").pipe(
      Flag.withSchema(SessionId),
      Flag.withDescription("The session ID to store; generated when omitted"),
      Flag.optional,
    ),
  },
  Effect.fn("session.put")(function* ({ task, id, usage }) {
    const stdio = yield* Stdio.Stdio;
    const chunks = yield* Stream.runCollect(stdio.stdin);
    const log = yield* Effect.try({
      try: () =>
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)),
      catch: () => new SessionInputError(),
    });
    if (String.startsWith("\uFEFF")(log)) return yield* new SessionInputError();
    const report = yield* Option.match(usage, {
      onNone: () => Effect.succeedNone,
      onSome: (file) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const bytes = yield* fs.readFile(file);
          const raw = yield* Effect.try({
            try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
            catch: () => new SessionInputError(),
          });
          const redacted = yield* Redactor.use((service) => service.redact(raw, "json")).pipe(
            Effect.provide(Redactor.layer),
          );
          return Option.some(redacted);
        }),
    });
    const cleaned = yield* Redactor.use((service) => service.redact(log)).pipe(
      Effect.provide(Redactor.layer),
    );
    const session = yield* Option.match(id, {
      onSome: Effect.succeed,
      onNone: () =>
        SecureRandom.SecureRandom.use((random) => random.uuidV4()).pipe(
          Effect.map((uuid) => SessionId.make(`s_${String.replace(/-/g, "")(uuid)}`)),
          Effect.provide(SecureRandom.layerWebCrypto),
        ),
    });
    const redactions = Option.match(report, {
      onNone: () => cleaned.redactions,
      onSome: (raw) =>
        Record.union(cleaned.redactions, raw.redactions, (left, right) => left + right),
    });
    const counts = Array.map(Record.toEntries(redactions), ([kind, count]) => `${kind}=${count}`);
    yield* Console.error(
      Array.isArrayNonEmpty(counts)
        ? `Redactions: ${Array.join(counts, ", ")}`
        : "Redactions: none",
    );
    // Opening the store can create its database. Only open it after every source and log line passed redaction.
    yield* TraceStore.use((store) =>
      store.put({
        id: session,
        taskId: task,
        log: cleaned.log,
        redactions,
        agent: null,
        model: null,
        startedAt: null,
        endedAt: null,
        ...Option.match(report, {
          onNone: () => ({}),
          onSome: (raw) => ({ usageReport: raw.log }),
        }),
      }),
    ).pipe(Effect.provide(TraceStore.layer));
    return yield* Console.log(session);
  }),
).pipe(Command.withDescription("Redact the session JSONL on standard input and store it locally"));

export const sessionCommand = Command.make("session").pipe(
  Command.withDescription("Manage local session logs"),
  Command.withSubcommands([put]),
);
