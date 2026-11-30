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
