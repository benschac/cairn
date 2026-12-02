import { expect, it } from "@effect/vitest";
import { Array, Option, Result, Schema, String } from "effect";

import {
  AGENTS_CLOSE,
  AGENTS_OPEN,
  AgentBlockBroken,
  agentBlockMarkersOf,
  agentBlockOf,
} from "../src/agent-block-markers.ts";

/** A line of text with no line ending and not a marker, as a person's AGENTS.md has. */
const Line = Schema.String.check(
  Schema.isPattern(/^[^\r\n`~]*$/u),
  Schema.makeFilter(
    (line) => String.trim(line) !== AGENTS_OPEN && String.trim(line) !== AGENTS_CLOSE,
  ),
);
const Lines = Schema.Array(Line).check(Schema.isMaxLength(8));
const Ending = Schema.Literals(["\n", "\r\n"]);
const Spaces = Schema.Literals(["", " ", "\t", "  "]);

const textOf = (lines: ReadonlyArray<string>, ending: string) => Array.join(lines, ending);

const broken = (lines: ReadonlyArray<string>) =>
  Result.match(agentBlockMarkersOf(lines), {
    onFailure: (error) => Option.some(error),
    onSuccess: () => Option.none<AgentBlockBroken>(),
  });

it.prop(
  "a text without markers has no block, whatever its line endings",
  [Lines, Ending],
  ([lines, ending]) => {
    expect(agentBlockMarkersOf(lines)).toEqual(Result.succeed(Option.none()));
    expect(agentBlockOf(textOf(lines, ending))).toEqual(Option.none());
  },
);

it.prop(
  "the block is the lines between the markers, with either line ending and spaces around the markers",
  [Lines, Lines, Lines, Ending, Spaces, Spaces],
  ([before, block, after, ending, indent, trailing]) => {
    const text = textOf(
      Array.flatten([
        before,
        [`${indent}${AGENTS_OPEN}${trailing}`],
        block,
        [`${indent}${AGENTS_CLOSE}${trailing}`],
        after,
      ]),
      ending,
    );
    expect(agentBlockOf(text)).toEqual(Option.some(block));
    expect(agentBlockMarkersOf(String.split("\n")(text))).toEqual(
      Result.succeed(
        Option.some({
          close: Array.length(before) + Array.length(block) + 1,
          open: Array.length(before),
        }),
      ),
    );
  },
);

it.prop(
  "markers with nothing between them hold an empty block",
  [Lines, Ending],
  ([lines, ending]) => {
    expect(
      agentBlockOf(textOf(Array.appendAll(lines, [AGENTS_OPEN, AGENTS_CLOSE]), ending)),
    ).toEqual(Option.some([]));
  },
);

it.prop(
  "a marker with other text on its line is not a marker",
  [Lines, Line, Line],
  ([lines, left, right]) => {
    const text = textOf(
      Array.appendAll(lines, [
        `${left}x${AGENTS_OPEN}`,
        `${AGENTS_CLOSE}${right}y`,
        `${AGENTS_OPEN} ${AGENTS_CLOSE}`,
      ]),
      "\n",
    );
    expect(agentBlockOf(text)).toEqual(Option.none());
    expect(broken(String.split("\n")(text))).toEqual(Option.none());
  },
);

it.prop(
  "a lone marker fails and names its line",
  [Lines, Lines, Schema.Boolean, Ending],
  ([before, after, opening, ending]) => {
    const marker = opening ? AGENTS_OPEN : AGENTS_CLOSE;
    const text = textOf(Array.flatten([before, [marker], after]), ending);
    expect(broken(String.split(ending)(text))).toEqual(
      Option.some(new AgentBlockBroken({ line: Array.length(before) + 1, marker })),
    );
    expect(agentBlockOf(text)).toEqual(Option.none());
  },
);

it.prop(
  "a closing marker above the opening one fails at the closing marker",
  [Lines, Lines, Lines],
  ([before, between, after]) => {
    const lines = Array.flatten([before, [AGENTS_CLOSE], between, [AGENTS_OPEN], after]);
    expect(broken(lines)).toEqual(
      Option.some(new AgentBlockBroken({ line: Array.length(before) + 1, marker: AGENTS_CLOSE })),
    );
  },
);

it.prop(
  "a second pair fails at its opening marker and a repeated marker at the repeat",
  [Lines, Lines, Lines, Schema.Boolean],
  ([before, between, after, second]) => {
    const pair = [AGENTS_OPEN, AGENTS_CLOSE];
    const lines = Array.flatten([before, pair, between, second ? pair : [AGENTS_OPEN], after]);
    const at = Array.length(before) + 2 + Array.length(between);
    expect(broken(lines)).toEqual(
      Option.some(new AgentBlockBroken({ line: at + 1, marker: AGENTS_OPEN })),
    );
  },
);

it.prop(
  "a closing marker repeated after the block fails at the repeat",
  [Lines, Lines, Lines],
  ([before, between, after]) => {
    const lines = Array.flatten([
      before,
      [AGENTS_OPEN, AGENTS_CLOSE],
      between,
      [AGENTS_CLOSE],
      after,
    ]);
    expect(broken(lines)).toEqual(
      Option.some(
        new AgentBlockBroken({
          line: Array.length(before) + 2 + Array.length(between) + 1,
          marker: AGENTS_CLOSE,
        }),
      ),
    );
  },
);

it.prop(
  "markers in a fenced example are not markers, and a block after it is still found",
  [Lines, Lines, Lines],
  ([before, block, after]) => {
    const example = ["```md", AGENTS_OPEN, "example", AGENTS_CLOSE, "```"];
    const lines = Array.flatten([before, example, [AGENTS_OPEN], block, [AGENTS_CLOSE], after]);
    expect(agentBlockOf(textOf(lines, "\n"))).toEqual(Option.some(block));
    expect(agentBlockOf(textOf(Array.flatten([before, example, after]), "\n"))).toEqual(
      Option.none(),
    );
  },
);

it("names the line and both markers in what it says", () => {
  const error = new AgentBlockBroken({ line: 4, marker: AGENTS_OPEN });
  expect(Schema.is(AgentBlockBroken)(error)).toBe(true);
  expect(error.message).toContain(AGENTS_OPEN);
  expect(error.message).toContain("line 4");
  expect(error.message).toContain(AGENTS_CLOSE);
});
