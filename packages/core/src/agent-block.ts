import { Array, Option, Result, String, pipe } from "effect";

import {
  AGENTS_CLOSE,
  AGENTS_OPEN,
  AgentBlockBroken,
  agentBlockMarkersOf,
  agentBlockOf,
  linesWithoutEndings,
  type AgentBlockMarkers,
} from "./agent-block-markers.ts";

export {
  AGENTS_CLOSE,
  AGENTS_OPEN,
  AgentBlockBroken,
  agentBlockMarkersOf,
  agentBlockOf,
  type AgentBlockMarkers,
} from "./agent-block-markers.ts";

/** `\r\n` when the first line of `text` ends in one, `\n` otherwise, as the file already uses. */
const endingOf = (text: string): "\n" | "\r\n" => {
  return Option.exists(pipe(text, String.split("\n"), Array.head), String.endsWith("\r"))
    ? "\r\n"
    : "\n";
};

/** The markers and the lines of `block` between them, each ended with `ending`. */
const blockText = (block: ReadonlyArray<string>, ending: string): string =>
  pipe(
    block,
    Array.prepend(AGENTS_OPEN),
    Array.append(AGENTS_CLOSE),
    Array.map((line) => `${line}${ending}`),
    Array.join(""),
  );

/**
 * `text` with the block and its markers after it. A text that does not end in a newline gets
 * one first, and one blank line separates the block from what came before. An empty text gets
 * the block alone.
 */
const appended = (text: string, block: ReadonlyArray<string>): string => {
  const ending = endingOf(text);
  const endsLine = String.endsWith("\n")(text);
  const endsBlank = endsLine && (String.endsWith("\n\n")(text) || String.endsWith("\n\r\n")(text));
  const separator = String.isEmpty(text)
    ? ""
    : endsBlank
      ? ""
      : endsLine
        ? ending
        : `${ending}${ending}`;
  return `${text}${separator}${blockText(block, ending)}`;
};

/** `text` with the lines between its markers replaced by `block`; every other byte is kept. */
const replaced = (
  text: string,
  block: ReadonlyArray<string>,
  { close, open }: AgentBlockMarkers,
): string => {
  const lines = String.split("\n")(text);
  const carriage = endingOf(text) === "\r\n" ? "\r" : "";
  return pipe(
    Array.take(lines, open + 1),
    Array.appendAll(Array.map(block, (line) => `${line}${carriage}`)),
    Array.appendAll(Array.drop(lines, close)),
    Array.join("\n"),
  );
};

/**
 * `text` when its block can be read back. A block appended to a text that ends inside an unclosed
 * code fence lands inside the fence, where no marker counts, so it fails with the opening marker's
 * line instead of leaving a block that `prd doctor` cannot see and `prd init` would append again.
 */
const readable = (text: string): Result.Result<string, AgentBlockBroken> =>
  Option.isSome(agentBlockOf(text))
    ? Result.succeed(text)
    : Result.fail(
        new AgentBlockBroken({
          line: pipe(
            linesWithoutEndings(text),
            Array.findLastIndex((line) => String.trim(line) === AGENTS_OPEN),
            Option.getOrElse(() => 0),
            (index) => index + 1,
          ),
          marker: AGENTS_OPEN,
        }),
      );

/**
 * `text`, an `AGENTS.md`, with the lines of `block` between its markers, each on a line of
 * its own and ended as the file's first line is: `\r\n` or `\n`. A block already there is
 * replaced and nothing outside the markers changes. With no markers the block and its markers
 * are appended. A text with a marker that does not pair up fails with `AgentBlockBroken`,
 * and `prd init` then writes nothing. The lines of `block` hold no line ending and no marker.
 */
export const withAgentBlock = (
  text: string,
  block: ReadonlyArray<string>,
): Result.Result<string, AgentBlockBroken> =>
  Result.flatMap(agentBlockMarkersOf(linesWithoutEndings(text)), (markers) =>
    Option.match(markers, {
      onNone: () => readable(appended(text, block)),
      onSome: (found) => Result.succeed(replaced(text, block, found)),
    }),
  );
