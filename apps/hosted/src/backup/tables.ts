import { Array, Record, Schema, String } from "effect";

/** Dependency order matters when restoring foreign keys and trigger-maintained counters. */
export const deploymentTables = [
  "user",
  "account",
  "organization",
  "member",
  "workspaces",
  "documents",
  "document_grants",
  "agents",
  "connections",
  "document_creations",
  "public_search",
  "public_search_backfill",
  "document_links",
  "document_link_backfill",
  "pending_revocations",
  "subscriptions",
  "billing_events",
  "billing_checkouts",
  "usage",
] as const;
export const roomTables = [
  "room_state",
  "revisions",
  "current",
  "events",
  "threads",
  "comments",
  "plans",
  "plan_records",
  "plan_snapshots",
  "snapshots",
  "gate_approvals",
  "idempotency",
] as const;
export const identifier = (value: string) => '"' + String.replaceAll('"', '""')(value) + '"';
export const tableNames = Schema.Array(Schema.Struct({ name: Schema.String }));
export const included = (order: ReadonlyArray<string>, present: typeof tableNames.Type) =>
  Array.filter(order, (table) => Array.some(present, ({ name }) => name === table));

export const accountSecrets = [
  "accessToken",
  "refreshToken",
  "idToken",
  "accessTokenExpiresAt",
  "refreshTokenExpiresAt",
] as const;

/** Both column names and their ordering come from the destination schema. */
export const validateRow = (
  columns: ReadonlyArray<string>,
  row: import("@prddd/contract/hosted/archive").Row,
) =>
  Array.isReadonlyArrayNonEmpty(columns) &&
  columns.length === Record.keys(row).length &&
  Array.every(columns, (column) => Record.has(row, column));

export const stageKey = (run: string, seq: number) => `admin-restore/${run}/${seq}`;
