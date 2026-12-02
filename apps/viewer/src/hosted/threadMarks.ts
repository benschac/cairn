import { PassageStep, type Trace } from "@prddd/contract";
import type { RevisionKind, ThreadView } from "@prddd/contract/hosted";
import { Array, Option, Order, Record, Schema } from "effect";

import { passageOf } from "../links.ts";
import type { ThreadedRange } from "../markdown-renderer.ts";
import { indexOf } from "../search.ts";
import { byStart } from "./discussion.ts";

// THE MARKS OF COMMENT THREADS IN THE PRD (spec.hosted-launch.comments-in-the-reader)

const decodePassage = Schema.decodeUnknownOption(PassageStep);

/** The ranges that overlap an earlier one are left out, so each stretch of text has one thread. */
const apart = (ranges: ReadonlyArray<ThreadedRange>): ReadonlyArray<ThreadedRange> =>
  Array.reduce(
    Array.sortWith(ranges, (each) => each.range.start, Order.Number),
    Array.empty<ThreadedRange>(),
    (kept, next) =>
      Option.exists(Array.last(kept), (last) => next.range.start < last.range.end)
        ? kept
        : Array.append(kept, next),
  );

/**
 * The stretches of a document's prose that open threads are about, while their text is still there, by the offset of the block that
 * holds them. A thread whose passage is no longer in the text marks nothing. Where two passages
 * overlap, the older thread keeps the overlap.
 */
export const threadMarksOf = (
  trace: Trace,
  threads: ReadonlyArray<ThreadView>,
  on: RevisionKind,
): Record.ReadonlyRecord<string, ReadonlyArray<ThreadedRange>> =>
  Record.map(
    Array.groupBy(
      Array.flatMap(
        Array.sort(
          Array.filter(
            threads,
            (thread) =>
              thread.status === "open" &&
              thread.anchorState.state === "attached" &&
              thread.anchor.on === on,
          ),
          byStart,
        ),
        (
          thread: ThreadView,
        ): ReadonlyArray<{ readonly offset: string; readonly threaded: ThreadedRange }> =>
          Option.match(
            Option.flatMap(
              Option.all({
                quote: Option.fromNullOr(thread.anchor.quote),
                section: Option.fromNullOr(thread.anchor.section),
              }),
              ({ quote, section }) => decodePassage({ kind: "passage", quote, section }),
            ),
            {
              onNone: () => [],
              onSome: (step) =>
                Option.match(passageOf(indexOf(trace), step.section, step.quote), {
                  onNone: () => [],
                  onSome: (blocks) =>
                    Array.map(blocks, ({ offset, range }) => ({
                      offset: `${offset}`,
                      threaded: { range, root: thread.root },
                    })),
                }),
            },
          ),
      ),
      ({ offset }) => offset,
    ),
    (entries) => apart(Array.map(entries, ({ threaded }) => threaded)),
  );
