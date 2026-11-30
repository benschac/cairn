import { Array, Option, Schema, String, Struct } from "effect";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Totals = Schema.Struct({
  cached_input_tokens: Count,
  input_tokens: Count,
  output_tokens: Count,
  reasoning_output_tokens: Count,
  total_tokens: Count,
});

const Context = Schema.Struct({
  payload: Schema.Struct({
    effort: Schema.optional(Schema.NullOr(Schema.String)),
    model: Schema.String,
  }),
  type: Schema.Literal("turn_context"),
});
const Snapshot = Schema.Struct({
  payload: Schema.Struct({
    info: Schema.Struct({ total_token_usage: Totals }),
    type: Schema.Literal("token_count"),
  }),
  timestamp: Schema.String,
  type: Schema.Literal("event_msg"),
});

const readLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([Context, Snapshot])),
);
const zero = {
  cached_input_tokens: 0,
  input_tokens: 0,
  output_tokens: 0,
  reasoning_output_tokens: 0,
  total_tokens: 0,
};

/** Read cumulative Codex usage in rollout order. Resumed counters start a new segment. */
export const codexUsageOf = (log: string) => {
  let previous: typeof Totals.Type = zero;
  let model: string | null = null;
  let reasoning: string | null = null;
  return Array.getSomes(
    Array.map(String.split(log, "\n"), (text) =>
      Option.flatMap(readLine(text), (line) => {
        if (line.type === "turn_context") {
          model = line.payload.model;
          reasoning = Option.getOrNull(Option.fromNullishOr(line.payload.effort));
          return Option.none();
        }
        const totals = line.payload.info.total_token_usage;
        const restarted = Array.some(Struct.keys(zero), (key) => totals[key] < previous[key]);
        const base = restarted ? zero : previous;
        previous = totals;
        if (totals.total_tokens === base.total_tokens) {
          return Option.none();
        }
        return Option.some({
          at: line.timestamp,
          cachedInput: totals.cached_input_tokens - base.cached_input_tokens,
          callKey: `${line.timestamp}:${totals.total_tokens}`,
          input: totals.input_tokens - base.input_tokens,
          model,
          output: totals.output_tokens - base.output_tokens,
          reasoning,
          reasoningTokens: totals.reasoning_output_tokens - base.reasoning_output_tokens,
        });
      }),
    ),
  );
};
