import type { Author, ThreadView } from "@prddd/contract/hosted";
import { Array, Struct } from "effect";

export const publicAuthor = (author: Author): Author => ({
  name: author.name,
  principal: { kind: "anonymous" },
});
export const publicThreadOf = (thread: ThreadView): ThreadView => ({
  ...thread,
  anchor:
    thread.anchorState.state === "changed" ? { ...thread.anchor, quote: null } : thread.anchor,
  anchorState:
    thread.anchorState.state === "changed"
      ? { ...thread.anchorState, original: null }
      : thread.anchorState,
  comments: Array.map(thread.comments, (comment) =>
    Struct.assign(comment, { author: publicAuthor(comment.author) }),
  ),
  resolvedBy: thread.resolvedBy === null ? null : publicAuthor(thread.resolvedBy),
});
