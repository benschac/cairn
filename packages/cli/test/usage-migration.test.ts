import { NodeServices } from "@effect/platform-node";
import { SqliteMigrator } from "@effect/sql-sqlite-node";
import { expect, it } from "@effect/vitest";
import { Array, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";

import { migration as init } from "../src/migrations/0001_init.ts";
import { migration as notes } from "../src/migrations/0002_notes.ts";
import { migration as labels } from "../src/migrations/0003_note_labels.ts";
import { migration as operations } from "../src/migrations/0004_operations.ts";
import { migrations, sqliteClient } from "../src/trace-store.ts";

const oldUsage = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table usage_reports(session_id text primary key references sessions(id), report text not null, stored_at text not null)`;
});

Array.forEach(["operations", "usage_reports"] as const, (source) => {
  it.effect(`keeps records from an existing slot-4 ${source} database`, () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const previous = SqliteMigrator.layer({
        loader: SqliteMigrator.fromRecord({
          "0001_init": init,
          "0002_notes": notes,
          "0003_note_labels": labels,
          [`0004_${source}`]: source === "operations" ? operations : oldUsage,
        }),
      });
      yield* Layer.build(previous);
      if (source === "operations") {
        yield* sql`insert into operations(id,name,started_at,owner_pid) values('saved','plan','2026-01-01',1)`;
      } else {
        yield* sql`insert into sessions(id,task_id,log,redactions,stored_at) values('s_saved','t1','','{}','2026-01-01')`;
        yield* sql`insert into usage_reports values('s_saved','original','2026-01-01')`;
      }
      yield* Layer.build(migrations);
      const journal = yield* sql`select id from operations`;
      const usage = yield* sql`select report from usage_reports`;
      expect(journal).toEqual(source === "operations" ? [{ id: "saved" }] : []);
      expect(usage).toEqual(source === "usage_reports" ? [{ report: "original" }] : []);
      const slots =
        yield* sql`select name from effect_sql_migrations where migration_id in (4,5) order by migration_id`;
      expect(slots).toEqual([{ name: "operations" }, { name: "usage_reports" }]);
    }).pipe(
      Effect.provide(sqliteClient(":memory:")),
      Effect.scoped,
      Effect.provide(NodeServices.layer),
    ),
  );
});
