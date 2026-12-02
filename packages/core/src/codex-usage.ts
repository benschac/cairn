import {
  Array,
  DateTime,
  HashSet,
  Option,
  Predicate,
  Record,
  Schema,
  String,
  Struct,
} from "effect";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Totals = Schema.Struct({
  cached_input_tokens: Count,
  cache_write_input_tokens: Schema.optionalKey(Count),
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

interface State {
  readonly previous: typeof Totals.Type;
  readonly model: string | null;
  readonly reasoning: string | null;
}

/** Read cumulative Codex usage in rollout order. Resumed counters start a new segment. */
export const codexUsageOf = (log: string) => {
  const start = Struct.assign(zero, { cache_write_input_tokens: 0 });
  const initial: State = { previous: start, model: null, reasoning: null };
  const [, calls] = Array.mapAccum(String.split(log, "\n"), initial, (state, text) =>
    Option.match(readLine(text), {
      onNone: () => [state, Option.none()] as const,
      onSome: (line) => {
        if (line.type === "turn_context") {
          const reasoning = Option.getOrNull(Option.fromNullishOr(line.payload.effort));
          return [
            Struct.assign(state, { model: line.payload.model, reasoning }),
            Option.none(),
          ] as const;
        }
        const { previous, model, reasoning } = state;
        const totals = line.payload.info.total_token_usage;
        const writes = totals.cache_write_input_tokens;
        const lastWrites = previous.cache_write_input_tokens;
        const restarted =
          Array.some(Struct.keys(zero), (key) => totals[key] < previous[key]) ||
          (Predicate.isNotUndefined(writes) &&
            Predicate.isNotUndefined(lastWrites) &&
            writes < lastWrites);
        const base = restarted ? start : previous;
        if (totals.total_tokens === base.total_tokens) {
          const kept =
            Predicate.isUndefined(writes) && Predicate.isNotUndefined(base.cache_write_input_tokens)
              ? Struct.assign(totals, { cache_write_input_tokens: base.cache_write_input_tokens })
              : totals;
          return [Struct.assign(state, { previous: kept }), Option.none()] as const;
        }
        const call = {
          at: line.timestamp,
          cachedInput: totals.cached_input_tokens - base.cached_input_tokens,
          callKey: `${line.timestamp}:${totals.total_tokens}`,
          input: totals.input_tokens - base.input_tokens,
          model,
          output: totals.output_tokens - base.output_tokens,
          reasoning,
          reasoningTokens: totals.reasoning_output_tokens - base.reasoning_output_tokens,
        };
        // A missing baseline cannot attribute cumulative writes to this particular call.
        const baseline = base.cache_write_input_tokens;
        return [
          Struct.assign(state, { previous: totals }),
          Option.some<typeof call & { readonly cacheWrite?: number }>(
            Predicate.isNotUndefined(writes) && Predicate.isNotUndefined(baseline)
              ? Struct.assign(call, { cacheWrite: writes - baseline })
              : call,
          ),
        ] as const;
      },
    }),
  );
  return Array.getSomes(calls);
};

const RateWindow = Schema.Struct({
  resets_at: Schema.Int,
  used_percent: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  window_minutes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
const RateLimits = Schema.Struct({
  payload: Schema.Struct({
    rate_limits: Schema.Struct({
      limit_id: Schema.optional(Schema.NullOr(Schema.String)),
      primary: Schema.optional(Schema.Unknown),
      secondary: Schema.optional(Schema.Unknown),
    }),
    type: Schema.Literal("token_count"),
  }),
  timestamp: Schema.String,
  type: Schema.Literal("event_msg"),
});
const readLimits = Schema.decodeUnknownOption(Schema.fromJsonString(RateLimits));
// Each window is read on its own, so an incomplete one does not hide the other.
const readWindow = Schema.decodeUnknownOption(RateWindow);

/**
 * One reading of a provider's rate-limit window. `window` names the limit and its length, such as
 * `codex-10080m`; an allowance is `<subscription id>:<window>`.
 */
export interface RateLimitSnapshot {
  readonly observedAt: DateTime.Utc;
  readonly window: string;
  readonly usedPercent: number;
  readonly windowMinutes: number;
  readonly resetsAt: DateTime.Utc;
}

const sameReading = (a: RateLimitSnapshot, b: RateLimitSnapshot) =>
  a.usedPercent === b.usedPercent && DateTime.Equivalence(a.resetsAt, b.resetsAt);

/**
 * Read Codex's rate-limit snapshots in rollout order, one per reported window. Codex repeats a
 * reading on every token count, so only the first and last of a run of equal readings are kept:
 * enough to see each change and how long the session held the window.
 */
export const codexRateLimitsOf = (log: string): ReadonlyArray<RateLimitSnapshot> => {
  const readings = Array.flatMap(String.split(log, "\n"), (text) =>
    Option.match(readLimits(text), {
      onNone: () => [],
      onSome: ({ payload, timestamp }) => {
        const limits = payload.rate_limits;
        const limit = Option.fromNullishOr(limits.limit_id);
        return Array.getSomes(
          Array.map([limits.primary, limits.secondary], (reported) =>
            Option.all({
              observedAt: DateTime.make(timestamp),
              window: readWindow(reported),
            }).pipe(
              Option.flatMap(({ observedAt, window }) =>
                Option.map(DateTime.make(window.resets_at * 1000), (resetsAt) => ({
                  observedAt: DateTime.toUtc(observedAt),
                  resetsAt: DateTime.toUtc(resetsAt),
                  usedPercent: window.used_percent,
                  window: Option.match(limit, {
                    onNone: () => `${window.window_minutes}m`,
                    onSome: (id) => `${id}-${window.window_minutes}m`,
                  }),
                  windowMinutes: window.window_minutes,
                })),
              ),
            ),
          ),
        );
      },
    }),
  );
  const indexed = Array.map(readings, (reading, index) => ({ index, reading }));
  const runs = Record.values(Array.groupBy(indexed, ({ reading }) => reading.window));
  const kept = HashSet.fromIterable(
    Array.flatMap(runs, (run) =>
      Array.map(
        Array.filter(run, ({ reading }, i) => {
          const repeats = (neighbour: Option.Option<{ readonly reading: RateLimitSnapshot }>) =>
            Option.exists(neighbour, (other) => sameReading(other.reading, reading));
          return !(repeats(Array.get(run, i - 1)) && repeats(Array.get(run, i + 1)));
        }),
        ({ index }) => index,
      ),
    ),
  );
  return Array.filter(readings, (_, index) => HashSet.has(kept, index));
};

const Stamped = Schema.Struct({ timestamp: Schema.String });
const readStamp = Schema.decodeUnknownOption(Schema.fromJsonString(Stamped));

/** When a rollout ran: its first and last timestamped lines, when it has any. */
export const codexSpanOf = (log: string) => {
  const times = Array.getSomes(
    Array.map(String.split(log, "\n"), (text) =>
      Option.flatMap(readStamp(text), ({ timestamp }) =>
        Option.map(DateTime.make(timestamp), DateTime.toUtc),
      ),
    ),
  );
  return Option.map(
    Array.match(times, { onEmpty: Option.none, onNonEmpty: Option.some }),
    (all) => ({
      end: Array.max(all, DateTime.Order),
      start: Array.min(all, DateTime.Order),
    }),
  );
};
