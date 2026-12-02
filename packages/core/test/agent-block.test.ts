import { expect, it } from "@effect/vitest";
import { Array, Option, Result, Schema, String } from "effect";

import {
  AGENTS_CLOSE,
  AGENTS_OPEN,
  AgentBlockBroken,
  agentBlockOf,
  withAgentBlock,
} from "../src/agent-block.ts";

/** A line of text with no line ending, no fence characters and not a marker. */
const Line = Schema.String.check(
  Schema.isPattern(/^[^\r\n`~]*$/u),
  Schema.makeFilter(
    (line) => String.trim(line) !== AGENTS_OPEN && String.trim(line) !== AGENTS_CLOSE,
  ),
);
const Lines = Schema.Array(Line).check(Schema.isMaxLength(8));
const Ending = Schema.Literals(["\n", "\r\n"]);

const textOf = (lines: ReadonlyArray<string>, ending: string) => Array.join(lines, ending);

const written = (text: string, block: ReadonlyArray<string>) =>
  Result.getOrThrow(withAgentBlock(text, block));

it.prop(
  "applying the block twice gives what applying it once gives",
  [Lines, Lines, Lines, Ending, Schema.Boolean],
  ([before, block, after, ending, withBlock]) => {
    const text = textOf(
      withBlock ? Array.flatten([before, [AGENTS_OPEN, "old", AGENTS_CLOSE], after]) : before,
      ending,
    );
    const once = written(text, block);
    expect(written(once, block)).toBe(once);
  },
);

it.prop(
  "a text with no markers keeps its own bytes, then at most one newline and one blank line, then the block",
  [Lines, Lines, Ending, Schema.Boolean],
  ([lines, block, ending, trailing]) => {
    const text = trailing ? `${textOf(lines, ending)}${ending}` : textOf(lines, ending);
    const result = written(text, block);
    // A text with no line ending of its own, such as an empty one, gets `\n`.
    const own = String.includes("\n")(text) ? ending : "\n";
    expect(String.startsWith(text)(result)).toBe(true);
    const rest = String.slice(String.length(text))(result);
    expect(
      Array.some(
        [`${AGENTS_OPEN}${own}`, `${own}${AGENTS_OPEN}${own}`, `${own}${own}${AGENTS_OPEN}${own}`],
        (prefix) => String.startsWith(prefix)(rest),
      ),
    ).toBe(true);
    expect(String.endsWith(`${AGENTS_CLOSE}${own}`)(result)).toBe(true);
  },
);

it.prop("an empty text gets the block alone", [Lines], ([block]) => {
  expect(written("", block)).toBe(
    `${textOf(Array.flatten([[AGENTS_OPEN], block, [AGENTS_CLOSE]]), "\n")}\n`,
  );
});

it.prop(
  "a text with both markers keeps every line outside them",
  [Lines, Lines, Lines, Lines, Ending, Schema.Boolean],
  ([before, old, block, after, ending, trailing]) => {
    const text = `${textOf(
      Array.flatten([before, [AGENTS_OPEN], old, [AGENTS_CLOSE], after]),
      ending,
    )}${trailing ? ending : ""}`;
    const expected = `${textOf(
      Array.flatten([before, [AGENTS_OPEN], block, [AGENTS_CLOSE], after]),
      ending,
    )}${trailing ? ending : ""}`;
    expect(written(text, block)).toBe(expected);
  },
);

it.prop(
  "the block read back from the result is the block that was written",
  [Lines, Lines, Ending],
  ([lines, block, ending]) => {
    expect(agentBlockOf(written(textOf(lines, ending), block))).toEqual(Option.some(block));
  },
);

it.prop(
  "a text with one marker fails with AgentBlockBroken at that marker",
  [Lines, Lines, Lines, Schema.Boolean, Ending],
  ([before, block, after, opening, ending]) => {
    const marker = opening ? AGENTS_OPEN : AGENTS_CLOSE;
    const text = textOf(Array.flatten([before, [marker], after]), ending);
    expect(withAgentBlock(text, block)).toEqual(
      Result.fail(new AgentBlockBroken({ line: Array.length(before) + 1, marker })),
    );
  },
);

it("appends with the line ending the first line has", () => {
  expect(written("one\r\ntwo", ["b"])).toBe(
    `one\r\ntwo\r\n\r\n${AGENTS_OPEN}\r\nb\r\n${AGENTS_CLOSE}\r\n`,
  );
  expect(written("one\ntwo\n", ["b"])).toBe(`one\ntwo\n\n${AGENTS_OPEN}\nb\n${AGENTS_CLOSE}\n`);
  expect(written("one\n\n", [])).toBe(`one\n\n${AGENTS_OPEN}\n${AGENTS_CLOSE}\n`);
});

it("fails with the opening marker's line when the text ends inside an unclosed code fence", () => {
  expect(withAgentBlock("one\n```md\ntwo\n", ["b"])).toEqual(
    Result.fail(new AgentBlockBroken({ line: 5, marker: AGENTS_OPEN })),
  );
});

it("keeps a bare carriage return's file stable when the block is added again", () => {
  const once = written("one\r", ["b"]);
  expect(written(once, ["b"])).toBe(once);
  expect(agentBlockOf(once)).toEqual(Option.some(["b"]));
});

it("adds a block of a hundred thousand lines", () => {
  const block = Array.replicate("entry", 100_000);
  expect(agentBlockOf(written("one", block))).toEqual(Option.some(block));
});
