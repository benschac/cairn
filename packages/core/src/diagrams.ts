import { DIAGRAM_SOURCE_LIMIT } from "@prddd/contract";
import { Array, Option, Predicate, Result, pipe } from "effect";
import { parse } from "pele";

import { outsideFence, stepFence, type FenceState } from "./markdown-fence.ts";
import { linesOf } from "./section-ids.ts";

/**
 * The parser's error for a Mermaid block, or nothing when it draws.
 *
 * `pele` parses synchronously and needs no DOM, so this runs in Node, in lint and in tests.
 * It parses with the same library and the same source limit the viewer draws with, so a block that
 * passes here draws there.
 */
export const drawsOf = (mermaid: string): Option.Option<string> =>
  pipe(
    Result.try({
      catch: (error) => (Predicate.isError(error) ? error.message : "The diagram did not parse"),
      try: () => parse(mermaid, { limit: DIAGRAM_SOURCE_LIMIT }),
    }),
    Result.getFailure,
  );

/** A fenced block tagged `mermaid` in a markdown document. */
export interface MermaidBlock {
  /** The 0-based index of the line one past the block: its closing fence, or the end of the document when it has none. */
  readonly end: number;
  /** What is between the fences, as `drawsOf` takes it. */
  readonly source: string;
  /** The 0-based index of the line of its opening fence. */
  readonly start: number;
}

/**
 * The Mermaid blocks of `markdown`, top to bottom. A fence opens at a fence line outside a fence
 * and closes at a line of the same character, as long and with no info string, as CommonMark has
 * it, so a Mermaid fence quoted inside a longer fence is not found. A block with no closing fence
 * runs to the end of the document. A fence inside a blockquote is not found.
 */
export const mermaidBlocksOf = (markdown: string): ReadonlyArray<MermaidBlock> => {
  const lines = linesOf(markdown);
  const sourceOf = (start: number, end: number) =>
    Array.join(Array.take(Array.drop(lines, start + 1), end - start - 1), "\n");
  const block = (start: number, sourceEnd: number, end: number): MermaidBlock => ({
    start,
    end,
    source: sourceOf(start, sourceEnd),
  });
  const [last, closed] = Array.mapAccum(lines, outsideFence, (state: FenceState, line, index) => {
    const next = stepFence(state, line, index);
    return [
      next,
      state.kind === "mermaid" && next.kind === "outside"
        ? Option.some(block(state.start, index, index + 1))
        : Option.none<MermaidBlock>(),
    ];
  });
  const blocks = Array.getSomes(closed);
  return last.kind === "mermaid"
    ? Array.append(blocks, block(last.start, Array.length(lines), Array.length(lines)))
    : blocks;
};

/** `markdown` without the lines of `blocks`, fences included. Nothing else changes. */
export const withoutMermaidBlocks = (
  markdown: string,
  blocks: ReadonlyArray<MermaidBlock>,
): string =>
  pipe(
    linesOf(markdown),
    Array.filter(
      (_, index) => !Array.some(blocks, (block) => index >= block.start && index < block.end),
    ),
    Array.join("\n"),
  );
