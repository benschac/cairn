import { operations } from "@prddd/contract";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Option,
  Path,
  Result,
  Schema,
  String,
} from "effect";

import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { sqliteClient } from "../src/trace-store.ts";
import { makeJournal } from "../src/operations/journal.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { runOperation, OperationContext } from "../src/operations/run.ts";
import { writeFileAtomic } from "../src/write-log.ts";

const write = (file: string, contents: string) =>
  writeFileAtomic(file, contents).pipe(Effect.orDie);
const refused = {
  message: "refused",
  operationError: () => ({ code: "refused", field: null, hint: "Try again." }),
};
const ids = {
  ...operations.ids,
  run: () =>
    Effect.gen(function* () {
      yield* write(".cairn/prd.md", "new PRD");
      yield* write(".cairn/prd.md", "updated PRD");
      return yield* Effect.fail(refused);
    }),
};
const warnings = {
  ...operations.status,
  output: Schema.Array(Schema.String),
  run: () => Effect.flatMap(OperationContext, (context) => context.interruptedWarnings),
};

it.effect("validates input before checking initialization and reports only files replaced", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const checkout = MainCheckout.fixed(root);
    const invoke = (input: unknown) =>
      runOperation(ids, input).pipe(Effect.result, Effect.provide(checkout));
    const invalid = yield* invoke({ check: "private-input-marker" });
    expect(Result.getFailure(invalid)).toMatchObject({
      value: { code: "invalid-input", field: "check", changed: [] },
    });
    const extra = yield* invoke({ check: true, "private-field-marker": "private-value-marker" });
    expect(Result.getFailure(extra)).toMatchObject({
      value: { message: "Invalid input.", field: null },
    });
    const missing = yield* invoke({ check: false });
    expect(Result.getFailure(missing)).toMatchObject({
      value: { code: "not-initialized", hint: "Call init first." },
    });
    yield* fs.makeDirectory(path.join(root, ".cairn"));
    const failed = yield* invoke({ check: false });
    expect(Result.getFailure(failed)).toMatchObject({
      value: { code: "refused", changed: [".cairn/prd.md"] },
    });
    const bytes = yield* fs.readFileString(path.join(root, ".cairn", "prd.md"));
    expect(bytes).toBe("updated PRD");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("status skips a live write and reports its interruption only once after cleanup", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const checkout = MainCheckout.fixed(root);
    yield* fs.makeDirectory(path.join(root, ".cairn"));
    const ready = yield* Deferred.make<void>();
    const op = {
      ...operations.ids,
      run: () =>
        Effect.gen(function* () {
          yield* write(".cairn/spec.md", "complete");
          yield* Deferred.succeed(ready, undefined);
          return yield* Effect.never;
        }),
    };
    const report = runOperation(warnings, { task: null }).pipe(Effect.provide(checkout));
    const writing = yield* runOperation(op, { check: false }).pipe(
      Effect.provide(checkout),
      Effect.forkChild,
    );
    yield* Deferred.await(ready);
    const active = yield* report;
    expect(active).toEqual([]);
    yield* Fiber.interrupt(writing);
    const after = yield* report;
    expect(after).toEqual(["ids was interrupted. Changed files: .cairn/spec.md."]);
    const again = yield* report;
    expect(again).toEqual([]);
    const contents = yield* fs.readDirectory(path.join(root, ".cairn"));
    expect(Array.some(contents, String.startsWith(".write-"))).toBe(false);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("recovers the published inode after a process dies between rename and recording", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(root, ".cairn");
    yield* fs.makeDirectory(directory);
    const report = runOperation(warnings, { task: null }).pipe(
      Effect.provide(MainCheckout.fixed(root)),
    );
    yield* report;
    const file = path.join(directory, "prd.md");
    yield* fs.writeFileString(file, "published");
    const stat = yield* fs.stat(file);
    const inode = Option.getOrThrow(stat.ino).toString();
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO operations(id,name,started_at,owner_pid) VALUES ('killed','ids','2026-11-29',2147483647)`;
      yield* sql`INSERT INTO operation_replacements VALUES ('killed','.cairn/prd.md',${stat.dev.toString()},${inode}), ('killed','.cairn/spec.md',${stat.dev.toString()},${inode})`;
    }).pipe(Effect.provide(sqliteClient(path.join(directory, "cairn.db"))));
    // Crash the second publisher after its rename. SQLite rolls back its transaction,
    // while the filesystem still holds the second inode.
    yield* Effect.gen(function* () {
      const journal = yield* makeJournal("second", "second-write", "2026-11-30", root);
      const draft = path.join(directory, "second-draft");
      yield* fs.writeFileString(draft, "second publication");
      const next = yield* fs.stat(draft);
      const nextInode = Option.getOrThrow(next.ino).toString();
      const device = next.dev.toString();
      yield* journal.staged(".cairn/prd.md", device, nextInode);
      const died = yield* Effect.exit(
        journal.publish(
          ".cairn/prd.md",
          device,
          nextInode,
          fs.rename(draft, file).pipe(Effect.andThen(Effect.die("interruption after rename"))),
        ),
      );
      expect(Exit.isFailure(died)).toBe(true);
      const bytes = yield* fs.readFileString(file);
      expect(bytes).toBe("second publication");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE operations SET owner_pid=2147483647 WHERE id='second'`;
    }).pipe(Effect.provide(sqliteClient(path.join(directory, "cairn.db"))));
    // An owner this process cannot see counts as gone only once its lease lapses.
    yield* TestClock.adjust(Duration.seconds(31));
    const recovered = yield* report;
    expect(recovered).toEqual([
      "ids was interrupted. Changed files: .cairn/prd.md.",
      "second-write was interrupted. Changed files: .cairn/prd.md.",
    ]);
    const second = yield* report;
    expect(second).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "init opens the journal after creating .cairn and a later defect reports its published files",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const checkout = MainCheckout.fixed(root);
      const directory = path.join(root, ".cairn");
      const reported: string[] = [];
      const init = {
        ...operations.init,
        run: () =>
          Effect.gen(function* () {
            yield* fs.makeDirectory(directory).pipe(Effect.orDie);
            const context = yield* OperationContext;
            yield* context.progress("writing", 0, 1);
            yield* write(".cairn/prd.md", "draft");
            return { created: [".cairn/prd.md"], agentFiles: [] };
          }),
      };
      const output = yield* runOperation(init, { agentFiles: false }, (message) =>
        Effect.sync(() => {
          reported.push(message);
        }),
      ).pipe(Effect.provide(checkout));
      expect(output.created).toEqual([".cairn/prd.md"]);
      expect(reported).toEqual(["writing"]);
      const crash = {
        ...operations.ids,
        run: () =>
          write(".cairn/spec.md", "published").pipe(
            Effect.andThen(Effect.die("private internal detail")),
          ),
      };
      const result = yield* runOperation(crash, { check: false }).pipe(
        Effect.result,
        Effect.provide(checkout),
      );
      expect(Result.getFailure(result)).toMatchObject({
        value: { code: "internal", changed: [".cairn/spec.md"] },
      });
      const rows = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT name,outcome FROM operations ORDER BY rowid`;
      }).pipe(Effect.provide(sqliteClient(path.join(directory, "cairn.db"))));
      expect(rows).toEqual([
        { name: "init", outcome: "ok" },
        { name: "ids", outcome: "failed" },
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects linked checkout entries during initial and deferred journal opening", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const target = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(root, ".cairn");
    const checkout = MainCheckout.fixed(root);
    const report = runOperation(warnings, { task: null }).pipe(
      Effect.result,
      Effect.provide(checkout),
    );
    yield* fs.symlink(target, directory);
    const linkedDir = yield* report;
    expect(Result.isFailure(linkedDir)).toBe(true);
    yield* fs.remove(directory);
    const init = {
      ...operations.init,
      run: () =>
        fs
          .symlink(target, directory)
          .pipe(Effect.as({ created: [], agentFiles: [] }), Effect.orDie),
    };
    const lazy = yield* runOperation(init, { agentFiles: false }).pipe(
      Effect.result,
      Effect.provide(checkout),
    );
    expect(Result.isFailure(lazy)).toBe(true);
    const targetFiles = yield* fs.readDirectory(target);
    expect(targetFiles).toEqual([]);
    yield* fs.remove(directory);
    yield* fs.makeDirectory(directory);
    yield* Effect.forEach(
      ["cairn.db", "cairn.db-shm", "cairn.db-wal", "cairn.db-journal"],
      (file) =>
        Effect.gen(function* () {
          const entry = path.join(directory, file);
          yield* fs.symlink(path.join(target, "absent"), entry);
          const result = yield* report;
          expect(Result.isFailure(result)).toBe(true);
          const files = yield* fs.readDirectory(directory);
          expect(files).toEqual([file]);
          yield* fs.remove(entry);
        }),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "refuses linked file writes and keeps published paths when closing the journal fails",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const directory = path.join(root, ".cairn");
      const checkout = MainCheckout.fixed(root);
      yield* fs.makeDirectory(directory);
      const publish = (target: string) =>
        runOperation(
          {
            ...operations.ids,
            run: () => write(target, "ok").pipe(Effect.as({ added: [], missing: 0 })),
          },
          { check: false },
        ).pipe(Effect.provide(checkout), Effect.result);
      yield* fs.symlink(directory, path.join(root, "alias"));
      yield* fs.symlink(path.join(directory, "target"), path.join(directory, "link"));
      yield* Effect.forEach(["alias/file", ".cairn/link", "../another-file"], (target) =>
        Effect.gen(function* () {
          const rejected = yield* publish(target);
          expect(Result.getFailure(rejected)).toMatchObject({ value: { changed: [] } });
        }),
      );
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TRIGGER fail_finish BEFORE UPDATE OF outcome ON operations BEGIN SELECT RAISE(ABORT, 'fixture'); END`;
      }).pipe(Effect.provide(sqliteClient(path.join(directory, "cairn.db"))));
      const late = yield* publish(".cairn/prd.md");
      expect(Result.getFailure(late)).toMatchObject({
        value: { code: "internal", changed: [".cairn/prd.md"] },
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("closes a failed publication with its renamed paths or retains recovery evidence", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(root, ".cairn");
    yield* fs.makeDirectory(directory);
    const checkout = MainCheckout.fixed(root);
    yield* runOperation(warnings, { task: null }).pipe(Effect.provide(checkout));
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TRIGGER fail_record BEFORE UPDATE OF changed ON operations
        WHEN NEW.outcome IS NULL BEGIN SELECT RAISE(ABORT, 'fixture'); END`;
      const invoke = runOperation(ids, { check: false }).pipe(
        Effect.result,
        Effect.provide(checkout),
      );
      const failed = yield* invoke;
      expect(Result.getFailure(failed)).toMatchObject({ value: { changed: [".cairn/prd.md"] } });
      const closed = yield* sql`SELECT outcome,changed FROM operations WHERE name='ids'`;
      expect(closed).toEqual([{ outcome: "failed", changed: '[".cairn/prd.md"]' }]);

      yield* sql`CREATE TRIGGER fail_finish BEFORE UPDATE OF outcome ON operations
        BEGIN SELECT RAISE(ABORT, 'fixture'); END`;
      const unclosed = yield* invoke;
      expect(Result.getFailure(unclosed)).toMatchObject({ value: { changed: [".cairn/prd.md"] } });
      const pending = yield* sql`SELECT path FROM operation_replacements JOIN operations
        ON operations.id=operation_replacements.operation_id WHERE outcome IS NULL`;
      expect(pending).toEqual([{ path: ".cairn/prd.md" }]);
    }).pipe(Effect.provide(sqliteClient(path.join(directory, "cairn.db"))));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("only a successful status acknowledges its warnings across overlapping readers", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(root, ".cairn");
    yield* fs.makeDirectory(directory);
    const checkout = MainCheckout.fixed(root);
    const report = runOperation(warnings, { task: null }).pipe(Effect.provide(checkout));
    yield* report;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO operations(id,name,started_at,outcome,owner_pid) VALUES ('old','init','2026-11-29','interrupted',1)`;
    }).pipe(Effect.provide(sqliteClient(path.join(directory, "cairn.db"))));
    const reserved = yield* Deferred.make<ReadonlyArray<string>>();
    const release = yield* Deferred.make<void>();
    const failing = {
      ...warnings,
      run: () =>
        Effect.gen(function* () {
          const context = yield* OperationContext;
          const found = yield* context.interruptedWarnings;
          yield* Deferred.succeed(reserved, found);
          yield* Deferred.await(release);
          return yield* Effect.fail(refused);
        }),
    };
    const first = yield* runOperation(failing, { task: null }).pipe(
      Effect.provide(checkout),
      Effect.result,
      Effect.forkChild,
    );
    const visible = yield* Deferred.await(reserved);
    expect(visible).toEqual(["init was interrupted. Changed files: none."]);
    const overlapping = yield* report;
    expect(overlapping).toEqual([]);
    yield* Deferred.succeed(release, undefined);
    const failed = yield* Fiber.join(first);
    expect(Result.isFailure(failed)).toBe(true);
    const retried = yield* report;
    expect(retried).toEqual(visible);
    const final = yield* report;
    expect(final).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "status refuses an open operation whose owner it cannot read instead of skipping it",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const directory = path.join(root, ".cairn");
      yield* fs.makeDirectory(directory);
      const report = runOperation(warnings, { task: null }).pipe(
        Effect.result,
        Effect.provide(MainCheckout.fixed(root)),
      );
      yield* report;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO operations(id,name,started_at,owner_pid) VALUES ('garbled','ids','2026-11-29','not-a-pid')`;
      }).pipe(Effect.provide(sqliteClient(path.join(directory, "cairn.db"))));
      const result = yield* report;
      expect(Result.getFailure(result)).toMatchObject({ value: { code: "internal" } });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("renews an operation's lease every 10 seconds while it runs and stops when it ends", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(root, ".cairn");
    yield* fs.makeDirectory(directory);
    /** Runs an operation that reports its id and then waits for `release`. */
    const waiting = Effect.fnUntraced(function* (release: Deferred.Deferred<void>) {
      const started = yield* Deferred.make<string>();
      const op = {
        ...operations.ids,
        run: () =>
          Effect.gen(function* () {
            const context = yield* OperationContext;
            yield* Deferred.succeed(started, context.id);
            yield* Deferred.await(release);
            return { added: [], missing: 0 };
          }),
      };
      const fiber = yield* runOperation(op, { check: false }).pipe(
        Effect.provide(MainCheckout.fixed(root)),
        Effect.forkChild,
      );
      const id = yield* Deferred.await(started);
      return { fiber, id };
    });
    // A second operation keeps the database open after the first ends, so a renewal that
    // outlived its operation would still land.
    const holdOpen = yield* Deferred.make<void>();
    const holder = yield* waiting(holdOpen);
    const release = yield* Deferred.make<void>();
    const { fiber, id } = yield* waiting(release);
    const renewed = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql`SELECT renewed_at FROM operations WHERE id=${id}`;
    }).pipe(Effect.provide(sqliteClient(path.join(directory, "cairn.db"))));
    const atStart = yield* renewed;
    expect(atStart).toEqual([{ renewedAt: 0 }]);
    yield* TestClock.adjust(Duration.seconds(10));
    const first = yield* renewed;
    expect(first).toEqual([{ renewedAt: 10_000 }]);
    yield* TestClock.adjust(Duration.seconds(10));
    const second = yield* renewed;
    expect(second).toEqual([{ renewedAt: 20_000 }]);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(fiber);
    yield* TestClock.adjust(Duration.seconds(30));
    const afterEnd = yield* renewed;
    expect(afterEnd).toEqual([{ renewedAt: 20_000 }]);
    yield* Deferred.succeed(holdOpen, undefined);
    yield* Fiber.join(holder.fiber);
  }).pipe(Effect.provide(NodeServices.layer)),
);
