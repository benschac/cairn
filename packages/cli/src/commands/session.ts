import { SessionId, TaskId } from "@prddd/contract";
import { allowanceIdOf } from "@prddd/core/allowance";
import { codexRateLimitsOf, codexSpanOf, codexUsageOf } from "@prddd/core/codex-usage";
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
import { Argument, Command, Flag } from "effect/cli";
import { Redactor } from "../redactor.ts";
import { TraceStore } from "../trace-store.ts";
import { loadConfig } from "../workspace.ts";

class SessionInputError extends Schema.TaggedError<
  SessionInputError,
  { readonly brand: unique symbol }
>()("SessionInputError", {}) {
  override get message() {
    return "Session input on stdin must be UTF-8 JSONL without a byte-order mark.";
  }
}

class SessionTooLargeError extends Schema.TaggedError<
  SessionTooLargeError,
  { readonly brand: unique symbol }
>()("SessionTooLargeError", { limit: Schema.Int }) {
  override get message() {
    return `Session input on stdin is larger than ${this.limit} bytes.`;
  }
}

class UsageReportInputError extends Schema.TaggedError<
  UsageReportInputError,
  { readonly brand: unique symbol }
>()("UsageReportInputError", { file: Schema.String }) {
  override get message() {
    return `The usage report ${this.file} must be UTF-8 JSON.`;
  }
}

/** The most stdin `prd session put` reads, so a runaway pipe fails instead of filling memory. */
const maxSessionBytes = 256 * 1024 * 1024;

/**
 * Collect the chunks of `input` into one buffer, failing as soon as they pass `limit` bytes.
 * `Stream.mkUint8Array` gathers the chunks and copies them once, at the end.
 */
export const boundedInput = <E, R>(input: Stream.Stream<Uint8Array, E, R>, limit: number) =>
  input.pipe(
    Stream.mapAccumEffect(
      () => 0,
      (size, chunk) =>
        size + chunk.length > limit
          ? Effect.fail(new SessionTooLargeError({ limit }))
          : Effect.succeed([size + chunk.length, [chunk]] as const),
    ),
    Stream.mkUint8Array,
  );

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
    format: Flag.ChoiceWithValue("format", [
      ["claude", "claude"],
      ["codex", "codex"],
    ] as const).pipe(
      Flag.withDescription("The log's format: claude, or a codex rollout whose usage is stored"),
      Flag.withDefault("claude"),
    ),
    parent: Flag.String("parent").pipe(
      Flag.withSchema(SessionId),
      Flag.withDescription("The stored session that started this one, when it is a subagent"),
      Flag.optional,
    ),
    purpose: Flag.ChoiceWithValue("purpose", [
      ["attempt", "attempt"],
      ["review", "review"],
      ["conflict", "conflict"],
    ] as const).pipe(
      Flag.withDescription("What the session was for: attempt, review or conflict"),
      Flag.optional,
    ),
  },
  Effect.fn("session.put")(function* ({ task, id, usage, format, parent, purpose }) {
    const stdio = yield* Stdio.Stdio;
    const input = yield* boundedInput(stdio.stdin, maxSessionBytes);
    const log = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(input),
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
            catch: () => new UsageReportInputError({ file }),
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
    // Read the calls from the redacted log, so nothing unredacted reaches the store.
    const calls = format === "codex" ? codexUsageOf(cleaned.log) : [];
    const counts = Array.map(Record.toEntries(redactions), ([kind, count]) => `${kind}=${count}`);
    yield* Console.error(
      Array.isArrayNonEmpty(counts)
        ? `Redactions: ${Array.join(counts, ", ")}`
        : "Redactions: none",
    );
    // Rate-limit snapshots belong to the one subscription Codex signs in; with none or several configured, which account reported them is not known.
    const codex =
      format === "codex"
        ? Array.filter((yield* loadConfig).subscriptions, (entry) => entry.harness === "codex")
        : [];
    const subscription = Array.length(codex) === 1 ? Array.head(codex) : Option.none();
    // A Codex rollout's timestamps bound the session, so overlap is judged on when it ran, not only on its readings.
    const span = format === "codex" ? codexSpanOf(cleaned.log) : Option.none();
    const snapshots = Option.match(subscription, {
      onNone: () => [],
      onSome: (found) =>
        Array.map(codexRateLimitsOf(cleaned.log), (reading) => ({
          allowanceId: allowanceIdOf(found.id, reading.window),
          observedAt: reading.observedAt,
          resetsAt: reading.resetsAt,
          usedPercent: reading.usedPercent,
          windowMinutes: reading.windowMinutes,
        })),
    });
    if (format === "codex") {
      yield* Console.error(`Usage calls: ${Array.length(calls)}`);
      yield* Console.error(
        Option.isSome(subscription)
          ? `Allowance snapshots: ${Array.length(snapshots)}`
          : "Allowance snapshots: not stored; configure exactly one subscription with harness codex",
      );
    }
    // Opening the store can create its database. Only open it after every source and log line passed redaction.
    yield* TraceStore.use((store) =>
      store.put({
        id: session,
        taskId: task,
        log: cleaned.log,
        redactions,
        agent: format === "codex" ? "codex" : null,
        calls,
        snapshots,
        model: null,
        parentId: Option.getOrNull(parent),
        purpose: Option.getOrNull(purpose),
        startedAt: Option.getOrNull(Option.map(span, ({ start }) => start)),
        endedAt: Option.getOrNull(Option.map(span, ({ end }) => end)),
        ...Option.match(report, {
          onNone: () => ({}),
          onSome: (raw) => ({ usageReport: raw.log }),
        }),
      }),
    ).pipe(Effect.provide(TraceStore.layer));
    return yield* Console.log(session);
  }),
).pipe(Command.withDescription("Redact the session JSONL on standard input and store it locally"));

/** `t1=0.6`: a task and its share of the session. */
const ShareArgument = Schema.TemplateLiteralParser([Schema.String, "=", Schema.NumberFromString]);

const allocate = Command.make(
  "allocate",
  {
    id: Argument.String("session").pipe(
      Argument.withSchema(SessionId),
      Argument.withDescription("The stored session to split"),
    ),
    shares: Argument.String("task=share").pipe(
      Argument.withDescription("A task and its share of the session, such as t1=0.6"),
      Argument.variadic(),
    ),
  },
  Effect.fn("session.allocate")(function* ({ id, shares: texts }) {
    const shares = yield* Schema.decodeUnknownEffect(Schema.Array(ShareArgument))(texts);
    yield* TraceStore.use((store) =>
      store.allocate(
        id,
        Array.map(shares, ([taskId, , share]) => ({ share, taskId })),
      ),
    ).pipe(Effect.provide(TraceStore.layer));
    return yield* Console.log(
      Array.isReadonlyArrayNonEmpty(shares)
        ? Array.join(
            Array.map(shares, ([taskId, , share]) => `${taskId}=${share}`),
            " ",
          )
        : "no shares",
    );
  }),
).pipe(
  Command.withDescription(
    "Split a stored session between tasks, replacing its split; shares add up to at most 1",
  ),
);

export const sessionCommand = Command.make("session").pipe(
  Command.withDescription("Manage local session logs"),
  Command.withSubcommands([put, allocate]),
);
