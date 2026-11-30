import { D1Client } from "@effect/sql-d1";
import { prepareMarkdown, markdownHash } from "../revision-markdown.ts";
import {
  type CreateDocumentInput,
  type DocumentId,
  HostedApi,
  type RevisionKind,
  type RoomSnapshot,
  NotFound,
  type WorkspaceId,
} from "@prddd/contract/hosted";
import { decide } from "@prddd/core/policy";
import { firstDocumentTitle } from "@prddd/core/anchors";
import { Array, Context, DateTime, Effect, Option, Struct } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { AccountSettings } from "../auth.ts";
import { directory } from "../d1/directory.ts";
import { HostedEnv } from "../env.ts";
import { authorize, authorizeRead, loadFacts } from "../facts.ts";
import { PlanSettings } from "../plans.ts";
import { currentPrincipal, Principals } from "../principal.ts";
import { type RoomClient, withRoom } from "../room/rpc.ts";
import { authorOf } from "./live.ts";
import { slugOfTitle } from "@prddd/core/document-title";

const headOf = (state: Pick<RoomSnapshot, "revisions">, kind: RevisionKind) =>
  Array.findFirst(state.revisions, (r) => r.kind === kind).pipe(Option.map((r) => r.id));

const currentBody = Effect.fn("currentBody")(function* (client: RoomClient, kind: RevisionKind) {
  const state = yield* client.documentHeads();
  const id = yield* Effect.fromOption(headOf(state, kind)).pipe(Effect.mapError(missing));
  const body = yield* client.readRevision({ id });
  return { body, state };
});

const missing = () => new NotFound({ message: "Not found." });
const factsFor = Effect.fn("directoryFacts")(function* (
  document: DocumentId | null,
  workspace: WorkspaceId | null,
) {
  const principal = yield* currentPrincipal;
  const { facts, accessEpoch } = yield* loadFacts(principal, { document, workspace, thread: null });
  return { facts, principal, epoch: Option.getOrNull(accessEpoch) };
});

const create = Effect.fn("createDocument")(function* (
  workspace: WorkspaceId,
  input: typeof CreateDocumentInput.Type,
) {
  const { facts, principal } = yield* factsFor(null, workspace);
  yield* authorize(facts, { _tag: "workspace.createDocument" });
  if (principal.kind !== "user") return yield* missing();
  const store = yield* directory;
  const { ROOMS } = yield* HostedEnv;
  const suppliedTitle = Option.fromUndefinedOr(input.title);
  const source = Option.getOrElse(
    Option.fromUndefinedOr(input.markdown),
    () => "# " + Option.getOrElse(suppliedTitle, () => "Untitled PRD"),
  );
  const prepared = yield* Effect.fromResult(prepareMarkdown(source, "prd"));
  const title = Option.getOrElse(suppliedTitle, () =>
    Option.getOrElse(firstDocumentTitle(source), () => "Untitled PRD"),
  );
  const hash = yield* markdownHash(prepared.bytes);
  const id = yield* store.begin(workspace, principal.userId, input.clientId, title, hash);
  const existing = yield* store.get(id);
  if (Option.isSome(existing)) return (yield* loaded(id, "document.read")).record;
  const author = yield* authorOf(principal);
  const saved = yield* withRoom(ROOMS.getByName(id), (client) =>
    client.save({
      documentId: id,
      kind: "prd",
      base: null,
      epoch: 0,
      author,
      markdown: source,
      clientId: input.clientId,
      initialize: true,
    }),
  );
  yield* store.publish(workspace, principal.userId, title, saved);
  return (yield* loaded(id, "document.read")).record;
});

const loaded = Effect.fn("directoryDocument")(function* (
  id: DocumentId,
  action: "document.read" | "document.export" | "document.history" | "document.edit",
) {
  const { get } = yield* directory;
  const found = yield* get(id);
  const { facts, epoch } = yield* factsFor(id, null);
  if (action === "document.edit") yield* authorize(facts, { _tag: action });
  else yield* authorizeRead(facts, { _tag: action });
  const record = yield* Effect.fromOption(found).pipe(Effect.mapError(missing));
  return { record, facts, epoch };
});

export const DocumentsLive = HttpApiBuilder.group(HostedApi, "documents", (handlers) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<
      D1Client.D1Client | HostedEnv | Principals | AccountSettings | PlanSettings
    >();
    const run = Effect.provideContext(
      Context.pick(
        D1Client.D1Client,
        HostedEnv,
        Principals,
        AccountSettings,
        PlanSettings,
      )(context),
    );
    return handlers
      .handle("create", ({ params, payload }) => create(params.id, payload).pipe(run))
      .handle("list", ({ params, query }) =>
        Effect.gen(function* () {
          const { facts } = yield* factsFor(null, params.id);
          yield* authorizeRead(facts, { _tag: "workspace.read" });
          const { list } = yield* directory;
          return yield* list(
            params.id,
            Option.getOrElse(Option.fromUndefinedOr(query.q), () => ""),
            facts,
          );
        }).pipe(run),
      )
      .handle("read", ({ params }) =>
        Effect.gen(function* () {
          const { facts, epoch } = yield* loaded(params.id, "document.read");
          const decision = decide(facts, { _tag: "document.read" });
          if (!decision.allowed || decision.access === "none") return yield* missing();
          const { ROOMS } = yield* HostedEnv;
          const { body, state } = yield* withRoom(ROOMS.getByName(params.id), (client) =>
            currentBody(client, "prd"),
          );
          // The room may have advanced while policy changed. Reauthorize the captured body.
          const checked = yield* loaded(params.id, "document.read");
          if (checked.epoch !== epoch) return yield* missing();
          const access = decide(checked.facts, { _tag: "document.read" }).access;
          if (access === "none") return yield* missing();
          return Struct.assign(checked.record, {
            current: { prd: body.id, spec: Option.getOrNull(headOf(state, "spec")) },
            markdown: body.markdown,
            hasPlan: state.traceHash !== null,
            access,
          });
        }).pipe(run),
      )
      .handle("rename", ({ params, payload }) =>
        Effect.gen(function* () {
          const { epoch } = yield* loaded(params.id, "document.edit");
          const sql = yield* D1Client.D1Client;
          const at = yield* DateTime.now;
          const now = DateTime.formatIso(at);
          const changed =
            yield* sql`update documents set title=${payload.title},updated_at=max(updated_at,${now}) where id=${params.id} and access_epoch=${epoch} returning id`.pipe(
              Effect.orDie,
            );
          if (Array.isReadonlyArrayEmpty(changed)) return yield* missing();
          const { get } = yield* directory;
          return yield* get(params.id).pipe(
            Effect.flatMap(Effect.fromOption),
            Effect.mapError(missing),
          );
        }).pipe(run),
      )
      .handleRaw("export", ({ params, query }) =>
        Effect.gen(function* () {
          const { record, epoch } = yield* loaded(
            params.id,
            query.revision === undefined ? "document.export" : "document.history",
          );
          const kind = Option.getOrElse(
            Option.fromUndefinedOr(query.kind),
            (): RevisionKind => "prd",
          );
          const { ROOMS } = yield* HostedEnv;
          const revision = query.revision;
          const body = yield* withRoom(ROOMS.getByName(params.id), (client) =>
            revision === undefined
              ? currentBody(client, kind).pipe(Effect.map((result) => result.body))
              : client.readRevision({ id: revision }),
          );
          const confirmed = yield* loaded(
            params.id,
            revision === undefined ? "document.export" : "document.history",
          );
          if (confirmed.epoch !== epoch) return yield* missing();
          if (query.kind !== undefined && body.kind !== kind) return yield* missing();
          return HttpServerResponse.text(body.markdown, {
            contentType: "text/markdown; charset=utf-8",
            headers: {
              "content-disposition": `attachment; filename="${slugOfTitle(record.title)}.md"`,
            },
          });
        }).pipe(run),
      );
  }),
);
