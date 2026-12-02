import { Array, Option, Result, Schema, String, pipe } from "effect";

import { outsideFence, stepFence } from "./markdown-fence.ts";

/** The marker above the agent block in `AGENTS.md`. */
export const AGENTS_OPEN = "<!-- cairn:agents -->";
/** The marker below it. */
export const AGENTS_CLOSE = "<!-- /cairn:agents -->";

/**
 * `AGENTS.md` has one of the block's markers without its pair: an opening marker never closed,
 * a closing marker with no opening marker above it, or a second pair of markers. `line` is the
 * 1-based line of the marker that does not pair up, and `marker` is its text. prddd refuses to
 * guess where the block ends, so `prd init` writes nothing to `AGENTS.md` and says to fix it.
 */
export class AgentBlockBroken extends Schema.TaggedError<
  AgentBlockBroken,
  { readonly brand: unique symbol }
>()("AgentBlockBroken", {
  line: Schema.Int,
  marker: Schema.String,
}) {
  override get message() {
    return `${this.marker} on line ${this.line} of AGENTS.md has no matching marker. Fix the markers so that ${AGENTS_OPEN} and ${AGENTS_CLOSE} each appear once, in that order, on lines of their own, then run prd init again.`;
  }
}

/** The 0-based lines of the opening and closing markers. */
export interface AgentBlockMarkers {
  readonly close: number;
  readonly open: number;
}

/** The lines of `text`, without their `\n` or `\r\n`. */
export const linesWithoutEndings = (text: string): ReadonlyArray<string> =>
  pipe(text, String.split("\n"), Array.map(String.replace(/\r$/u, "")));

/**
 * Where the block's markers are in `lines`, or nothing when there are none. A marker is a line
 * of its own outside a code fence, ignoring spaces around it. They must be one opening marker and then one closing
 * marker; anything else is an `AgentBlockBroken` naming the first marker that breaks that.
 */
export const agentBlockMarkersOf = (
  lines: ReadonlyArray<string>,
): Result.Result<Option.Option<AgentBlockMarkers>, AgentBlockBroken> => {
  const { markers: found } = Array.reduce(
    lines,
    {
      fence: outsideFence,
      markers: Array.empty<{ readonly index: number; readonly text: string }>(),
    },
    ({ fence, markers }, line, index) => {
      const text = String.trim(line);
      const marker = fence.kind === "outside" && (text === AGENTS_OPEN || text === AGENTS_CLOSE);
      return {
        fence: stepFence(fence, line, index),
        markers: marker ? Array.append(markers, { index, text }) : markers,
      };
    },
  );
  const unpaired = Option.orElse(
    Array.findFirst(
      found,
      (marker, at) => at >= 2 || marker.text !== (at === 0 ? AGENTS_OPEN : AGENTS_CLOSE),
    ),
    () => (Array.length(found) === 1 ? Array.head(found) : Option.none()),
  );
  return Option.match(unpaired, {
    onNone: () =>
      Result.succeed(
        Option.zipWith(Array.get(found, 0), Array.get(found, 1), (opening, closing) => ({
          close: closing.index,
          open: opening.index,
        })),
      ),
    onSome: (marker) =>
      Result.fail(new AgentBlockBroken({ line: marker.index + 1, marker: marker.text })),
  });
};

/**
 * The lines between the block's markers in `text`, ignoring line endings, or nothing when it has
 * no block. A text whose markers do not pair up has no block either; `prd init` is what reports
 * that (`AgentBlockBroken`).
 */
export const agentBlockOf = (text: string): Option.Option<ReadonlyArray<string>> => {
  const lines = linesWithoutEndings(text);
  return pipe(
    agentBlockMarkersOf(lines),
    Result.getOrElse(() => Option.none<AgentBlockMarkers>()),
    Option.map(({ close, open }) => Array.take(Array.drop(lines, open + 1), close - open - 1)),
  );
};
