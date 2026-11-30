import {
  Array,
  Effect,
  Option,
  Order,
  Predicate,
  RegExp as Rx,
  Record,
  Schema,
  String,
} from "effect";

/** The adapter collects file values and the current environment before calling core. */
export interface RedactionSecrets {
  readonly env: ReadonlyArray<string>;
  readonly deny: ReadonlyArray<string>;
}

export class RedactionError extends Schema.TaggedError<
  RedactionError,
  { readonly brand: unique symbol }
>()("RedactionError", {
  line: Schema.Int,
}) {
  override get message() {
    return `Session redaction failed on line ${this.line}`;
  }
}

interface Span {
  readonly start: number;
  end: number;
  readonly kind: string;
}

const patterns: ReadonlyArray<readonly [string, RegExp]> = [
  ["pem", /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/gu],
  ["bearer", /\bBearer[ \t]+[A-Za-z0-9._~+/=-]+/giu],
  ["anthropic", /sk-ant-[A-Za-z0-9_-]+/gu],
  ["openai", /sk-(?!ant-)[A-Za-z0-9_-]+/gu],
  ["github", /(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/gu],
  ["aws", /(?:AKIA|ASIA)[A-Z0-9]{16}/gu],
  ["slack", /xox[abeprs]-[A-Za-z0-9-]+/gu],
  ["jwt", /eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/gu],
];
const decodeLine = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const textCodec = Schema.fromJsonString(Schema.String);
const decodeString = Schema.decodeSync(textCodec);
const encodeString = Schema.encodeSync(textCodec);

const literalSpans = (value: string, secret: string, kind: string) => {
  const pattern = new RegExp(`(?=${Rx.escape(secret)})`, "gu");
  return Array.map(Array.fromIterable(String.matchAll(pattern)(value)), (match) => {
    const start = Option.getOrThrow(Option.fromUndefinedOr(match.index));
    return { start, end: start + secret.length, kind };
  });
};

/** Return the whole redacted session or one location-only error. No input or secret is attached to errors. */
export const redact = (jsonl: string, secrets: RedactionSecrets) =>
  Effect.suspend(() => {
    const env = Array.dedupe(Array.filter(secrets.env, (value) => value.length >= 8));
    const deny = Array.dedupe(Array.filter(secrets.deny, String.isNonEmpty));
    let redactions: Readonly<Record<string, number>> = {};
    const lines = String.split("\n")(jsonl);
    return Effect.forEach(lines, (line, index) =>
      Effect.try({
        try: () => {
          if (String.isEmpty(line) && index === Array.length(lines) - 1) return line;
          decodeLine(line);
          // Work on each decoded JSON string while preserving numbers and other JSON lexemes.
          return /("(?:[^"\\]|\\[\s\S])*")(\s*:)?/gu[Symbol.replace](
            line,
            (raw: string, quoted: string, colon?: string) => {
              const value = decodeString(quoted);
              const spans = Array.sortWith(
                Array.appendAll(
                  Array.flatMap(patterns, ([kind, pattern]) =>
                    Array.map(Array.fromIterable(String.matchAll(pattern)(value)), (m) => ({
                      start: Option.getOrThrow(Option.fromUndefinedOr(m.index)),
                      end: Option.getOrThrow(Option.fromUndefinedOr(m.index)) + m[0].length,
                      kind,
                    })),
                  ),
                  Array.appendAll(
                    Array.flatMap(env, (s) => literalSpans(value, s, "env")),
                    Array.flatMap(deny, (s) => literalSpans(value, s, "deny")),
                  ),
                ),
                (s: Span) => s.start,
                Order.Number,
              );
              if (Array.isArrayEmpty(spans)) return raw;
              // Rewriting secret-bearing object keys could silently collapse distinct fields.
              if (colon !== undefined) throw new Error("secret in key");
              const merged: Array<Span> = [];
              // loop: coalesce overlapping matches before emitting markers, never rescan a replacement.
              for (const span of spans) {
                const previous = Option.getOrUndefined(Array.last(merged));
                if (Predicate.isNotUndefined(previous) && span.start < previous.end)
                  previous.end = Math.max(previous.end, span.end);
                else merged.push(span);
              }
              let pos = 0;
              const parts = Array.map(merged, (span) => {
                const prefix = String.slice(pos, span.start)(value);
                pos = span.end;
                redactions = Record.set(
                  redactions,
                  span.kind,
                  Option.getOrElse(Record.get(redactions, span.kind), () => 0) + 1,
                );
                return prefix + `[REDACTED:${span.kind}]`;
              });
              return encodeString(Array.join(parts, "") + String.slice(pos)(value));
            },
          );
        },
        catch: () => new RedactionError({ line: index + 1 }),
      }),
    ).pipe(Effect.map((clean) => ({ log: Array.join(clean, "\n"), redactions })));
  });
