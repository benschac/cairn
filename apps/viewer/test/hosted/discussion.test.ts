import { NoteId } from "@prddd/contract";
import { Comment, ThreadView } from "@prddd/contract/hosted";
import { it } from "@effect/vitest";
import { Array, Option, Schema, Struct } from "effect";
import { expect } from "vitest";

import {
  commentAdded,
  commentReplaced,
  noteOfSteps,
  notePathOf,
  threadWithComment,
  threadsOn,
  threadsOutside,
  threadsWith,
} from "../../src/hosted/discussion.ts";

// The pure parts of the comment threads: which thread a comment belongs to, how a thread the room
// sent replaces its older self, and how a comment's address is read back.

const author = { name: "Ada", principal: { kind: "user", userId: "u_ada" } };

/** A comment of the thread whose root is `thread`. */
const commentOf = (thread: string, id: string, at: string, body = "Text.") => ({
  at,
  author,
  body,
  editedAt: null,
  id,
  thread,
  version: 1,
});

const threadOf = (
  root: string,
  section: string | null,
  comments = [commentOf(root, root, "2026-11-05T10:00:00.000Z")],
) =>
  Schema.decodeUnknownSync(ThreadView)({
    anchor: {
      document: "doc_cccccccccccc",
      on: "prd",
      quote: null,
      revision: "rev_aaaaaaaaaaaa",
      section,
    },
    anchorState: { state: "attached" },
    comments,
    resolvedAt: null,
    resolvedBy: null,
    root,
    status: "open",
  });

const FIRST = threadOf("n_aaaaaaaa", "prd.goal");
const SECOND = threadOf("n_bbbbbbbb", "prd.goal", [
  commentOf("n_bbbbbbbb", "n_bbbbbbbb", "2026-11-05T11:00:00.000Z"),
  commentOf("n_bbbbbbbb", "n_cccccccc", "2026-11-05T12:00:00.000Z"),
]);
const WHOLE = threadOf("n_dddddddd", null);
const decodeComment = Schema.decodeUnknownSync(Comment);

it("a comment's thread is the one that holds it, a reply included", () => {
  const threads = [FIRST, SECOND];
  expect(Option.map(threadWithComment(threads, "n_cccccccc"), Struct.get("root"))).toEqual(
    Option.some("n_bbbbbbbb"),
  );
  expect(Option.isNone(threadWithComment(threads, "n_zzzzzzzz"))).toBe(true);
});

it("a thread the room sent replaces its older self, and one it has not seen is added", () => {
  const resolved = Schema.decodeUnknownSync(ThreadView)(
    Struct.assign(Schema.encodeSync(ThreadView)(FIRST), { status: "resolved" }),
  );
  const replaced = threadsWith([FIRST, SECOND], resolved);
  expect(Array.map(replaced, Struct.get("status"))).toEqual(["resolved", "open"]);
  expect(Array.length(threadsWith([FIRST], SECOND))).toBe(2);
  // Hearing it twice is hearing it once.
  expect(threadsWith(threadsWith([FIRST], SECOND), SECOND)).toEqual(threadsWith([FIRST], SECOND));
});

it("a comment the room already sent is not added twice, and an edit replaces the comment in place", () => {
  const reply = decodeComment(commentOf("n_bbbbbbbb", "n_cccccccc", "2026-11-05T12:00:00.000Z"));
  expect(commentAdded(SECOND, reply)).toBe(SECOND);
  const edited = decodeComment(
    commentOf("n_bbbbbbbb", "n_cccccccc", "2026-11-05T12:00:00.000Z", "Changed."),
  );
  expect(Array.map(commentReplaced(SECOND, edited).comments, Struct.get("body"))).toEqual([
    "Text.",
    "Changed.",
  ]);
  const later = decodeComment(commentOf("n_bbbbbbbb", "n_eeeeeeee", "2026-11-05T13:00:00.000Z"));
  expect(Array.map(commentAdded(SECOND, later).comments, Struct.get("id"))).toEqual([
    "n_bbbbbbbb",
    "n_cccccccc",
    "n_eeeeeeee",
  ]);
});

it("a section's threads are those about it, oldest first, and the rest are about no section the PRD has", () => {
  const threads = [SECOND, FIRST, WHOLE];
  expect(Array.map(threadsOn(threads, "prd.goal", "prd"), Struct.get("root"))).toEqual([
    "n_aaaaaaaa",
    "n_bbbbbbbb",
  ]);
  expect(Array.map(threadsOutside(threads, ["prd.goal"], "prd"), Struct.get("root"))).toEqual([
    "n_dddddddd",
  ]);
  // A thread about a section the PRD has lost is still reachable from the title.
  expect(Array.map(threadsOutside(threads, ["prd.other"], "prd"), Struct.get("root"))).toHaveLength(
    3,
  );
  expect(threadsOn(threads, "prd.goal", "spec")).toEqual([]);
});

it.prop("the address of any comment reads back as that comment", [NoteId], ([id]) => {
  expect(noteOfSteps(`note/${id}`)).toEqual(Option.some(id));
  expect(notePathOf("/w/w_a/d/doc_b", id)).toBe(`/w/w_a/d/doc_b/note/${id}`);
});

it("an address that is not a comment's names none", () => {
  expect(Option.isNone(noteOfSteps(""))).toBe(true);
  expect(Option.isNone(noteOfSteps("section/prd.goal"))).toBe(true);
  expect(Option.isNone(noteOfSteps("note/"))).toBe(true);
});
