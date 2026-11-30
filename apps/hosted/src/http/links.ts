import { D1Client } from "@effect/sql-d1";
import { type SectionId } from "@prddd/contract";
import {
  type Backlink,
  DocumentId,
  HostedApi,
  NotFound,
  type Principal,
  type ResolvedLink,
} from "@prddd/contract/hosted";
import { docHref } from "@prddd/core/doc-links";
import { decide } from "@prddd/core/policy";
import { sectionsOf } from "@prddd/core/sections";
import { Array, Context, Effect, Equal, Option, Record, Schema, String, Struct } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { directory } from "../d1/directory.ts";
import { edges } from "../d1/links.ts";
import { publicText } from "../d1/search.ts";
import { HostedEnv } from "../env.ts";
import { authorizeRead, loadFacts } from "../facts.ts";
import { currentPrincipal, Principals } from "../principal.ts";
import { withRoom } from "../room/rpc.ts";

const factsFor = (principal: Principal, document: DocumentId) =>
  loadFacts(principal, { document, workspace: null, thread: null });
/** Resolve one target under the requesting principal, keeping metadata out of every denied result. */
const preview = Effect.fn("linkPreview")(function* (principal: Principal, id: DocumentId) {
  const { facts, accessEpoch } = yield* factsFor(principal, id);
  if (!decide(facts, { _tag: "document.read" }).allowed) return Option.none();
  const { get } = yield* directory;
  const record = yield* get(id);
  if (Option.isNone(record)) return Option.none();
  const { ROOMS } = yield* HostedEnv;
  // The room's head, not the directory's mirror of it, which can lag behind a save.
  const body = yield* withRoom(ROOMS.getByName(id), (client) =>
    Effect.gen(function* () {
      const { revisions } = yield* client.documentHeads();
      const head = yield* Effect.fromOption(Array.findFirst(revisions, (r) => r.kind === "prd"));
      return yield* client.readRevision({ id: head.id });
    }),
  ).pipe(Effect.option);
  if (Option.isNone(body)) return Option.none();
  const markdown = body.value.markdown;
  const sections = Record.fromEntries(
    Array.flatMap(sectionsOf(markdown), (s) => (s.id === undefined ? [] : [[s.id, s] as const])),
  );
  const documentExcerpt = String.slice(0, 160)(publicText(markdown).body);
  const recheck = yield* factsFor(principal, id);
  if (
    !Equal.equals(accessEpoch, recheck.accessEpoch) ||
    !decide(recheck.facts, { _tag: "document.read" }).allowed
  )
    return Option.none();
  const { title, workspaceId } = record.value;
  return Option.some({
    epoch: accessEpoch,
    details: (section: SectionId | null) => {
      const match = Option.flatMap(Option.fromNullOr(section), (s) => Record.get(sections, s));
      return {
        title,
        workspaceId,
        sectionTitle: Option.getOrNull(Option.map(match, (s) => s.title)),
        excerpt: Option.match(match, {
          onNone: () => documentExcerpt,
          onSome: (s) => String.slice(0, 160)(publicText(s.body).body),
        }),
      };
    },
  });
});
const resolvedEdges = Effect.fn("resolvedDocumentEdges")(function* (
  principal: Principal,
  id: DocumentId,
  backwards: boolean,
) {
  const list = yield* edges(id, backwards);
  const groups = Record.values(Array.groupBy(list, (row) => row.id));
  const previews = yield* Effect.forEach(groups, (group) =>
    Effect.gen(function* () {
      const document = Array.headNonEmpty(group).id;
      const target = yield* preview(principal, document);
      return { document, group, target };
    }),
  );
  // All collected epochs are observed in the same D1 snapshot after the last room read.
  const sql = yield* D1Client.D1Client;
  const ids = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Array(DocumentId)))(
    Array.map(previews, (p) => p.document),
  ).pipe(Effect.orDie);
  const current = yield* sql<{
    id: string;
    epoch: number;
  }>`select id,access_epoch as epoch from documents where id in(select value from json_each(${ids}))`.pipe(
    Effect.orDie,
  );
  const epochs = Record.fromEntries(Array.map(current, (row) => [row.id, row.epoch] as const));
  return Array.flatMap(previews, ({ document, group, target }) => {
    const allowed = Option.filter(target, (t) =>
      Equal.equals(Record.get(epochs, document), t.epoch),
    );
    return Array.map(group, ({ section }) => ({
      id: document,
      section,
      found: Option.map(allowed, (t) => t.details(section)),
    }));
  });
});
export const links = Effect.fn("documentLinks")(function* (principal: Principal, id: DocumentId) {
  const rows = yield* resolvedEdges(principal, id, false);
  return Array.map(rows, ({ id: target, section, found }): ResolvedLink => {
    const href = docHref({ target, section });
    return Option.match(found, {
      onNone: (): ResolvedLink => ({ href, state: "unavailable" }),
      onSome: (details): ResolvedLink =>
        Struct.assign({ href, state: "readable" as const }, details),
    });
  });
});
const backlinks = Effect.fn("documentBacklinks")(function* (principal: Principal, id: DocumentId) {
  const rows = yield* resolvedEdges(principal, id, true);
  return Array.getSomes(
    Array.map(rows, ({ id: source, section, found }) =>
      Option.map(found, ({ title, sectionTitle, workspaceId }): Backlink => ({
        id: source,
        section,
        title,
        sectionTitle,
        workspaceId,
      })),
    ),
  );
});
const read = <A, E, R>(
  id: DocumentId,
  body: (p: Principal, id: DocumentId) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const principal = yield* currentPrincipal;
    const first = yield* factsFor(principal, id);
    yield* authorizeRead(first.facts, { _tag: "document.read" });
    const result = yield* body(principal, id);
    const last = yield* factsFor(principal, id);
    yield* authorizeRead(last.facts, { _tag: "document.read" });
    if (!Equal.equals(first.accessEpoch, last.accessEpoch))
      return yield* new NotFound({ message: "Not found." });
    return result;
  });
export const DocumentLinksLive = HttpApiBuilder.group(HostedApi, "documentLinks", (handlers) =>
  Effect.gen(function* () {
    const ctx = yield* Effect.context<HostedEnv | D1Client.D1Client | Principals>();
    const run = Effect.provideContext(Context.pick(HostedEnv, D1Client.D1Client, Principals)(ctx));
    return handlers
      .handle("links", ({ params }) => read(params.id, links).pipe(run))
      .handle("backlinks", ({ params }) => read(params.id, backlinks).pipe(run));
  }),
);
