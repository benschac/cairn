import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { Document, type DocumentId } from "@prddd/contract/hosted";
import { Array, Effect, Option, Schema, String } from "effect";
import { D1Client } from "@effect/sql-d1";

/** Text a visitor can discover. HTML and fenced code do not enter the search index. */
const visible = (node: Nodes): string => {
  if (node.type === "code" || node.type === "html") return "";
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  if (node.type === "image" || node.type === "imageReference") return node.alt ?? "";
  if ("children" in node) return Array.join(Array.map(node.children, visible), " ");
  return "";
};
const clean = (text: string) => String.trim(String.replaceAll(/\s+\{#[^}]+\}|\s+/gu, " ")(text));
export const publicText = (markdown: string) => {
  const tree = fromMarkdown(markdown);
  const paragraph = Array.findFirst(tree.children, (node) => node.type === "paragraph");
  return {
    body: clean(visible(tree)),
    description: Option.match(paragraph, {
      onNone: () => "",
      onSome: (p) => String.slice(0, 160)(clean(visible(p))),
    }),
  };
};
export const PublicEntry = Schema.Struct({
  id: Document.fields.id,
  workspaceId: Document.fields.workspaceId,
  title: Document.fields.title,
  updatedAt: Document.fields.updatedAt,
});
export type PublicEntry = typeof PublicEntry.Type;

export const searchRows = Effect.fn("publicSearch")(function* (text: string) {
  const sql = yield* D1Client.D1Client;
  const q = Array.filter(String.split(String.trim(text), /\s+/u), String.isNonEmpty);
  const clause = Array.isReadonlyArrayEmpty(q)
    ? sql`1=1`
    : sql`d.id in(select document_id from public_search where public_search match ${Array.join(
        Array.map(q, (term) => '"' + String.replaceAll('"', '""')(term) + '"'),
        " AND ",
      )})`;
  return yield* sql`select d.id,d.workspace_id as "workspaceId",d.title,d.updated_at as "updatedAt"
    from documents d where d.visibility='public' and ${clause} order by d.updated_at desc,d.id`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(PublicEntry))),
    Effect.orDie,
  );
});

/** Replace a row with the current title only while it is still public at this revision. */
export const indexBody = (db: D1Database, id: DocumentId, revision: string, body: string) => [
  db
    .prepare(
      "delete from public_search where document_id=? and exists(select 1 from documents where id=? and current_prd=?)",
    )
    .bind(id, id, revision),
  db
    .prepare(
      "insert into public_search(document_id,title,body) select id,title,? from documents where id=? and visibility='public' and current_prd=?",
    )
    .bind(body, id, revision),
];
