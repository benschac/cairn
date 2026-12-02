import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { SessionId } from "@prddd/contract";
import { taskUsageOf } from "@prddd/core/usage";
import { Array, DateTime, Effect, FileSystem, Path, Schema, Stdio, Stream } from "effect";
import { Command } from "effect/cli";
import { boundedInput, sessionCommand } from "../src/commands/session.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { SqlClient } from "effect/sql";
import { sqliteClient, TraceStore } from "../src/trace-store.ts";

const put = (input: Uint8Array, flags: ReadonlyArray<string> = []) =>
  Command.runWith(sessionCommand, { version: "test", renderErrors: false })(
    Array.appendAll(["put", "--task", "t7", "--id", "s_abc123"], flags),
  ).pipe(Effect.provide(Stdio.layerTest({ stdin: Stream.make(input) })));

it.effect("session put stores only the redacted JSONL with the requested task and ID", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, ".cairn"));
      yield* fs.writeFileString(path.join(root, ".env"), "TOKEN=long-local-secret");
      const log = new TextEncoder().encode('{"tool":"long-local-secret"}\n');
      const saved = yield* Effect.gen(function* () {
        yield* put(log);
        return yield* TraceStore.use((store) => store.get(SessionId.make("s_abc123"))).pipe(
          Effect.provide(TraceStore.layer),
        );
      }).pipe(Effect.provide(MainCheckout.fixed(root)));
      expect([saved.log, saved.taskId, saved.redactions]).toEqual([
        '{"tool":"[REDACTED:env]"}\n',
        "t7",
        { env: 1 },
      ]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("malformed JSONL and invalid UTF-8 both fail before opening the database", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, ".cairn"));
      const bom = new TextEncoder().encode('\uFEFF{"valid":true}\n');
      const okay = new TextEncoder().encode('{"valid":true}\n{');
      yield* Effect.forEach([bom, okay, new Uint8Array([123, 34, 255, 34, 58, 49, 125])], (bytes) =>
        Effect.flip(put(bytes)).pipe(Effect.provide(MainCheckout.fixed(root))),
      );
      const exists = yield* fs.exists(path.join(root, ".cairn", "cairn.db"));
      expect(exists).toBe(false);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("redacts a multiline raw usage report and stores its original JSON formatting", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, ".cairn"));
      yield* fs.writeFileString(path.join(root, ".env"), "PRIVATE=long-secret-value");
      const file = path.join(root, "usage.json");
      yield* fs.writeFileString(file, '{\n  "usage": "long-secret-value",\n  "tokens": 7\n}');
      yield* put(new TextEncoder().encode('{"safe":true}'), ["--usage", file]).pipe(
        Effect.provide(MainCheckout.fixed(root)),
      );
      const reports = yield* SqlClient.SqlClient.use(
        (sql) => sql`select session_id as id, report from usage_reports`,
      ).pipe(Effect.provide(sqliteClient(path.join(root, ".cairn", "cairn.db"))));
      expect(reports).toEqual([
        { id: "s_abc123", report: '{\n  "usage": "[REDACTED:env]",\n  "tokens": 7\n}' },
      ]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("names the usage report, not stdin, when the report is not UTF-8", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, ".cairn"));
      const file = path.join(root, "report.bin");
      yield* fs.writeFile(file, new Uint8Array([123, 34, 255, 34, 58, 49, 125]));
      const failure = yield* Effect.flip(
        put(new TextEncoder().encode('{"safe":true}'), ["--usage", file]).pipe(
          Effect.provide(MainCheckout.fixed(root)),
        ),
      );
      expect(failure.message).toContain(file);
      expect(failure.message).not.toContain("stdin");
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("stops reading stdin past its size limit", () =>
  Effect.gen(function* () {
    const chunks = Stream.make(new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6]));
    const whole = yield* boundedInput(chunks, 6);
    expect(whole).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]));
    const failure = yield* Effect.flip(boundedInput(chunks, 5));
    expect(failure.message).toContain("larger than");
  }),
);

const rollout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* path.fromFileUrl(
    new URL("../../core/test/fixtures/codex/usage.jsonl", import.meta.url),
  );
  return yield* fs.readFile(file);
});

const usageOf = (task: string) =>
  TraceStore.use((store) => store.usage).pipe(
    Effect.provide(TraceStore.layer),
    Effect.map(({ allocations, calls, sessions }) =>
      taskUsageOf(task, sessions, calls, allocations),
    ),
  );

const run = (flags: ReadonlyArray<string>, stdin: Uint8Array = new Uint8Array()) =>
  Command.runWith(sessionCommand, { version: "test", renderErrors: false })(flags).pipe(
    Effect.provide(Stdio.layerTest({ stdin: Stream.make(stdin) })),
  );

it.effect(
  "stores a Codex rollout's calls, a subagent's under its parent, and splits a session",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        yield* fs.makeDirectory(path.join(root, ".cairn"));
        const log = yield* rollout;
        yield* Effect.gen(function* () {
          yield* run(["put", "--task", "t7", "--id", "s_parent1", "--format", "codex"], log);
          const missing = yield* Effect.flip(
            run(["put", "--task", "t7", "--id", "s_orphan1", "--parent", "s_nobody1"], log),
          );
          yield* run(
            [
              "put",
              "--task",
              "t7",
              "--id",
              "s_child01",
              "--format",
              "codex",
              "--parent",
              "s_parent1",
              "--purpose",
              "review",
            ],
            log,
          );
          const stored = yield* TraceStore.use((store) =>
            store.get(SessionId.make("s_child01")),
          ).pipe(Effect.provide(TraceStore.layer));
          const whole = yield* usageOf("t7");
          yield* run(["allocate", "s_parent1", "t7=0.6", "t8=0.4"]);
          const shared = yield* Effect.all([usageOf("t7"), usageOf("t8")]);
          const tooMuch = yield* Effect.flip(run(["allocate", "s_parent1", "t7=0.6", "t8=0.5"]));
          const malformed = yield* Effect.flip(run(["allocate", "s_parent1", "t7:0.6"]));
          expect(missing.message).toContain("s_nobody1");
          expect([stored.agent, stored.parentId, stored.purpose]).toEqual([
            "codex",
            "s_parent1",
            "review",
          ]);
          // Two snapshots per rollout, stored under two sessions, counted for one.
          expect([whole.total.calls, whole.total.input, Array.length(whole.sessions)]).toEqual([
            4,
            77253 * 2,
            1,
          ]);
          expect(Array.map(shared, (usage) => usage.total.input)).toEqual([
            expect.closeTo(77253 * 2 * 0.6, 6),
            expect.closeTo(77253 * 2 * 0.4, 6),
          ]);
          expect(tooMuch.message).toContain("more than 1");
          expect(malformed).toBeDefined();
        }).pipe(Effect.provide(MainCheckout.fixed(root)));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const limits = (timestamp: string, used: number) =>
  encodeJson({
    payload: {
      info: null,
      rate_limits: {
        limit_id: "codex",
        primary: { resets_at: 1794842434, used_percent: used, window_minutes: 10080 },
        secondary: null,
      },
      type: "token_count",
    },
    timestamp,
    type: "event_msg",
  });

it.effect(
  "a Codex rollout's rate-limit snapshots are stored under the one codex subscription",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        yield* fs.makeDirectory(path.join(root, ".cairn"));
        const log = new TextEncoder().encode(
          Array.join(
            [limits("2026-11-10T00:58:30.000Z", 14), limits("2026-11-10T01:30:00.000Z", 17)],
            "\n",
          ),
        );
        const stored = yield* Effect.gen(function* () {
          yield* run(["put", "--task", "t7", "--id", "s_noconf1", "--format", "codex"], log);
          yield* fs.writeFileString(
            path.join(root, ".cairn", "config.json"),
            encodeJson({ subscriptions: [{ harness: "codex", id: "codex-pro" }] }),
          );
          yield* run(["put", "--task", "t7", "--id", "s_conf001", "--format", "codex"], log);
          return yield* TraceStore.use((store) =>
            Effect.all([store.allowanceSnapshots, store.get(SessionId.make("s_conf001"))]),
          ).pipe(Effect.provide(TraceStore.layer));
        }).pipe(Effect.provide(MainCheckout.fixed(root)));
        const [snapshots, conf] = stored;
        expect([conf.startedAt, conf.endedAt]).toEqual([
          DateTime.makeUnsafe("2026-11-10T00:58:30.000Z"),
          DateTime.makeUnsafe("2026-11-10T01:30:00.000Z"),
        ]);
        expect(
          Array.map(snapshots, ({ allowanceId, sessionId, usedPercent }) => [
            sessionId,
            allowanceId,
            usedPercent,
          ]),
        ).toEqual([
          ["s_conf001", "codex-pro:codex-10080m", 14],
          ["s_conf001", "codex-pro:codex-10080m", 17],
        ]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);
