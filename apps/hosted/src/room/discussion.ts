import { publicThreadOf, publicAuthor } from "./public-thread.ts";
import { NoteId } from "@prddd/contract";
import { anchorStateOf, proseOf } from "@prddd/core/anchors";
import { sectionsOf } from "@prddd/core/sections";
import {
  Anchor,
  Author,
  Comment,
  type CommentEdit,
  Forbidden,
  InvalidInput,
  NotFound,
  StaleComment,
  Thread,
  type RevisionId,
  type RevisionKind,
  type ThreadView,
  randomId,
} from "@prddd/contract/hosted";
import { Array, Cache, DateTime, Effect, Equal, Option, Schema, String, Struct } from "effect";
import { SqlClient } from "effect/sql";
import { makeRevisions, type Writer } from "./revisions.ts";
import { RoomWrites } from "./writes.ts";

const CommentRow = Comment.pipe(Schema.fieldsAssign({ author: Schema.fromJsonString(Author) }));
const ThreadRow = Schema.Struct({
  root: NoteId,
  anchor: Schema.fromJsonString(Anchor),
  status: Thread.fields.status,
  resolvedAt: Thread.fields.resolvedAt,
  resolvedBy: Schema.NullOr(Schema.fromJsonString(Author)),
});
const missing = () => new NotFound({ message: "Not found." });
const invalid = (message: string) => new InvalidInput({ field: "anchor", message });
const authorJson = Schema.encodeEffect(Schema.fromJsonString(Author));
const dbError = { SqlError: Effect.die, SchemaError: Effect.die };
export const makeDiscussion = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const writes = yield* RoomWrites;
  const revisions = yield* makeRevisions;
  const findComment = Effect.fn("discussion.comment")(function* (id: NoteId) {
    const rows = yield* sql`select * from comments where id=${id}`.pipe(Effect.orDie);
    const row = yield* Effect.fromOption(Array.head(rows)).pipe(Effect.mapError(missing));
    return yield* Schema.decodeUnknownEffect(CommentRow)(row).pipe(Effect.orDie);
  });
  const view = Effect.fn("discussion.thread")(function* (
    root: NoteId,
    history: boolean,
    source: Pick<typeof revisions, "read" | "current"> = revisions,
  ) {
    const rows =
      yield* sql`select root,anchor,status,resolved_by,resolved_at from threads where root=${root}`.pipe(
        Effect.orDie,
      );
    const row = yield* Effect.fromOption(Array.head(rows)).pipe(Effect.mapError(missing));
    const thread = yield* Schema.decodeUnknownEffect(ThreadRow)(row).pipe(Effect.orDie);
    const comments = yield* sql`select * from comments where thread=${root} order by rowid`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.NonEmptyArray(CommentRow))),
      Effect.orDie,
    );
    const { anchor } = thread;
    const head = yield* source
      .current(anchor.on)
      .pipe(Effect.flatMap(Effect.fromOption), Effect.mapError(missing));
    const current = yield* source.read(head.id);
    let state = anchorStateOf(current, anchor);
    if (history && state.state === "changed") {
      const original = yield* source.read(anchor.revision);
      const sectionTitle = Option.getOrElse(
        Array.findFirst(sectionsOf(original.markdown), (s) => s.id === anchor.section).pipe(
          Option.map((s) => s.title),
        ),
        () => String.toUpperCase(anchor.on),
      );
      state = Struct.assign(state, { original: { sectionTitle, quote: anchor.quote } });
    }
    const result: ThreadView = { ...thread, comments, anchorState: state };
    return history ? result : publicThreadOf(result);
  });
  const list = Effect.fn("discussion.list")(function* (history: boolean) {
    const rows = yield* sql<{ root: NoteId }>`select root from threads order by rowid`.pipe(
      Effect.orDie,
    );
    // Reuse current PRD/spec heads and bodies across threads for this read; bound retained R2 bodies.
    const heads = yield* Cache.make({ capacity: 2, lookup: revisions.current });
    const bodies = yield* Cache.make({ capacity: 4, lookup: revisions.read });
    const source = {
      current: (kind: RevisionKind) => Cache.get(heads, kind),
      read: (id: RevisionId) => Cache.get(bodies, id),
    };
    return yield* Effect.forEach(rows, (r) => view(r.root, history, source));
  });
  const inserted = Effect.fn("discussion.add")(function* (
    input: Writer & {
      clientId: string;
      body: string;
      anchor?: Anchor;
      root?: NoteId;
      history: boolean;
    },
  ) {
    const id = NoteId.make(randomId("n"));
    const key = yield* Schema.encodeEffect(
      Schema.fromJsonString(
        Schema.Tuple([Schema.String, Author.fields.principal, Schema.String, Schema.String]),
      ),
    )(["discussion", input.author.principal, input.root ?? "new", input.clientId]).pipe(
      Effect.orDie,
    );
    const root = input.root ?? id;
    const result = yield* writes
      .acceptOnce(
        { clientId: key, epoch: input.epoch, result: Schema.Union([Comment, NoteId]) },
        (next) =>
          Effect.gen(function* () {
            const now = yield* DateTime.now;
            const at = DateTime.formatIso(now);
            const author = yield* authorJson(input.author);
            if (input.anchor !== undefined) {
              const a = input.anchor;
              if (a.document !== input.documentId)
                return yield* invalid("The anchor belongs to a different document.");
              const head = yield* revisions.current(a.on);
              if (!input.history && !Option.exists(head, (h) => h.id === a.revision))
                return yield* missing();
              const rev = yield* revisions.read(a.revision);
              if (rev.kind !== a.on)
                return yield* invalid("The revision belongs to a different document kind.");
              const prose = proseOf(rev.markdown, a.section);
              if (
                Option.isNone(prose) ||
                (a.quote !== null && !String.includes(a.quote)(prose.value))
              )
                return yield* invalid(
                  "The section or passage was not found in the named revision.",
                );
              const anchor = yield* Schema.encodeEffect(Schema.fromJsonString(Anchor))(a);
              yield* sql`insert into threads(root,anchor,status,created_at) values(${root},${anchor},'open',${at})`;
            } else {
              yield* findComment(root).pipe(Effect.filterOrFail((c) => c.thread === root, missing));
            }
            yield* sql`insert into comments(id,thread,author,body,at) values(${id},${root},${author},${input.body},${at})`;
            const thread = yield* view(root, true);
            const seq = yield* next;
            return {
              result: yield* findComment(id),
              messages: [{ type: "thread" as const, thread, seq }],
            };
          }),
      )
      .pipe(Effect.catchTags(dbError));
    return Schema.is(NoteId)(result) ? yield* findComment(result) : result;
  });
  const edit = Effect.fn("discussion.edit")(function* (
    input: Writer & CommentEdit & { note: NoteId },
  ) {
    return yield* writes
      .accept(input.epoch, (next) =>
        Effect.gen(function* () {
          const current = yield* findComment(input.note);
          if (!Equal.equals(current.author.principal, input.author.principal))
            return yield* new Forbidden({ message: "Only the author can edit this comment." });
          if (current.version !== input.version)
            return yield* new StaleComment({
              current,
              message: "The comment changed. Read its current version.",
            });
          const now = yield* DateTime.now;
          const at = DateTime.formatIso(now);
          yield* sql`update comments set body=${input.body}, edited_at=${at},version=version+1 where id=${input.note}`;
          const result = yield* findComment(input.note);
          const thread = yield* view(current.thread, true);
          const seq = yield* next;
          return { result, messages: [{ type: "thread" as const, thread, seq }] };
        }),
      )
      .pipe(Effect.catchTags(dbError));
  });
  const setStatus = Effect.fn("discussion.setStatus")(function* (
    input: Writer & { root: NoteId; resolved: boolean; history: boolean },
  ) {
    return yield* writes
      .accept(input.epoch, (next) =>
        Effect.gen(function* () {
          const original = yield* findComment(input.root).pipe(
            Effect.filterOrFail((c) => c.thread === input.root, missing),
          );
          if (
            input.author.principal.kind === "agent" &&
            !Equal.equals(original.author.principal, input.author.principal)
          )
            return yield* new Forbidden({
              message: "An agent can resolve only a thread it started.",
            });
          const status = input.resolved ? "resolved" : "open";
          const existing = yield* view(input.root, input.history);
          if (existing.status === status) return { result: existing, messages: [] };
          const now = yield* DateTime.now;
          const at = input.resolved ? DateTime.formatIso(now) : null;
          const author = input.resolved ? yield* authorJson(input.author) : null;
          yield* sql`update threads set status=${status},resolved_at=${at},resolved_by=${author} where root=${input.root}`;
          const thread = yield* view(input.root, true);
          const seq = yield* next;
          return {
            result: input.history ? thread : publicThreadOf(thread),
            messages: [{ type: "thread" as const, thread, seq }],
          };
        }),
      )
      .pipe(Effect.catchTags(dbError));
  });
  return {
    view,
    list,
    inserted,
    edit,
    setStatus,
    comment: (note: NoteId, history: boolean) =>
      findComment(note).pipe(
        Effect.map((c) => (history ? c : Struct.assign(c, { author: publicAuthor(c.author) }))),
      ),
  };
});
