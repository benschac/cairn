import { readFileSync } from "node:fs";
import { expect, it } from "@effect/vitest";
import { Array, Number, Option, Schema, String } from "effect";
import { codexUsageOf } from "../src/codex-usage.ts";

const fixture = readFileSync(new URL("./fixtures/codex/usage.jsonl", import.meta.url), "utf8");
const [context, first, second] = Schema.decodeUnknownSync(
  Schema.Tuple([Schema.String, Schema.String, Schema.String]),
)(String.split(String.trim(fixture), "\n"));
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

it("attributes deltas to the current model and restarts after a resumed counter", () => {
  const log = [
    first,
    first,
    context,
    second,
    String.replace("gpt-6.1-sol", "new-model")(context),
    first,
  ];
  const calls = codexUsageOf(Array.join(log, "\n"));
  expect(calls).toHaveLength(3);
  expect(calls[0]).toMatchObject({ input: 37894, model: null, reasoning: null });
  expect(calls[1]).toMatchObject({
    at: "2026-11-05T02:06:24.445Z",
    cachedInput: 39168,
    callKey: "2026-11-05T02:06:24.445Z:78699",
    input: 39359,
    model: "gpt-6.1-sol",
    output: 39,
    reasoning: "high",
    reasoningTokens: 0,
  });
  expect(calls[2]).toMatchObject({
    cachedInput: 6912,
    input: 37894,
    model: "new-model",
    output: 1407,
  });
});

const snapshot = (input: number, output: number, reasoning: number) =>
  encode({
    timestamp: `time-${input}`,
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: {
          input_tokens: input,
          cached_input_tokens: 0,
          output_tokens: output,
          reasoning_output_tokens: reasoning,
          total_tokens: input + output,
        },
      },
    },
  });

it("resets when an individual counter drops even if the total grew", () => {
  const calls = codexUsageOf(
    Array.join([snapshot(900, 100, 4), snapshot(1200, 20, 8), snapshot(1220, 40, 15)], "\n"),
  );
  expect(
    Array.map(calls, ({ input, output, reasoningTokens }) => [input, output, reasoningTokens]),
  ).toEqual([
    [900, 100, 4],
    [1200, 20, 8],
    [20, 20, 7],
  ]);
});

it.prop(
  "counts exactly the final token total in each segment",
  [Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10000 })))],
  ([values]) => {
    const records = Array.map(values, (total, i) =>
      encode({
        payload: {
          info: {
            total_token_usage: {
              cached_input_tokens: 0,
              input_tokens: total,
              output_tokens: 0,
              reasoning_output_tokens: 0,
              total_tokens: total,
            },
          },
          type: "token_count",
        },
        timestamp: `time-${i}`,
        type: "event_msg",
      }),
    );
    const segmentEnds = Array.filter(values, (n, i) =>
      Option.match(Array.get(values, i + 1), { onNone: () => true, onSome: (next) => n > next }),
    );
    expect(Number.sumAll(Array.map(codexUsageOf(Array.join(records, "\n")), (c) => c.input))).toBe(
      Number.sumAll(segmentEnds),
    );
  },
);

const withWrites = (row: string, writes: number) =>
  String.replace('"cache_write_input_tokens":0', `"cache_write_input_tokens":${writes}`)(row);

it("reports cache-write deltas only when both counter readings are available", () => {
  const without = String.replace('"cache_write_input_tokens":0,', "")(first);
  const calls = codexUsageOf(
    Array.join(
      [
        context,
        withWrites(first, 4),
        without,
        withWrites(second, 11),
        without,
        withWrites(second, 17),
      ],
      "\n",
    ),
  );
  expect(calls[0]).toMatchObject({ cacheWrite: 4 });
  expect(calls[1]).toMatchObject({ cacheWrite: 7 });
  expect(calls[2]).not.toHaveProperty("cacheWrite");
  expect(calls[3]).not.toHaveProperty("cacheWrite");
  expect(codexUsageOf(first)[0]).toMatchObject({ cacheWrite: 0 });
});
