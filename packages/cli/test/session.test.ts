import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { SessionId } from "@prddd/contract";
import { Array, Effect, FileSystem, Path, Stdio, Stream } from "effect";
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
