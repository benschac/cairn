import {
  Array,
  Effect,
  Iterable,
  Option,
  Order,
  Predicate,
  RegExp as Rx,
  Record,
  Result,
  Schema,
  String,
} from "effect";

/**
 * The adapter collects file values and the current environment before calling core. `env` holds
 * `.env*` values and their current environment values, of which those under 8 characters are
 * noise such as `PORT=3000`. `credentials` holds the keys and tokens prddd itself reads, which are
 * secrets at any length.
 */
export interface RedactionSecrets {
  readonly env: ReadonlyArray<string>;
  readonly credentials: ReadonlyArray<string>;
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
  ["slack", /(?:xox[abeprs]|xapp|xoxe(?:\.xox[abp])?)-[A-Za-z0-9_-]+/gu],
];
const decodeLine = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const textCodec = Schema.fromJsonString(Schema.String);
const decodeString = Schema.decodeSync(textCodec);
const encodeString = Schema.encodeSync(textCodec);

const decodeHeaderText = Schema.decodeOption(Schema.StringFromBase64Url);
const decodeHeader = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({ alg: Schema.String, enc: Schema.optionalKey(Schema.String) }),
  ),
);
const headerOf = (text: string) => Option.flatMap(decodeHeaderText(text), decodeHeader);
/** A signed token's payload and signature after its header. */
const signed = /\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/uy;
/** An encrypted token's four parts after its header; the encrypted key can be empty. */
const encrypted = /\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+/uy;
/**
 * Walk token runs once, lazily; a run without a following dot cannot be a compact JOSE header. A
 * header that names `enc` is an encrypted token and tries its five parts first; any other tries
 * the three parts of a signed token first, so dotted words after a signature stay.
 */
const jwtSpans = (value: string): ReadonlyArray<Span> => {
  // The runs inside a token found already (its payload starts `eyJ` too) start no other token.
  let covered = 0;
  return Array.fromIterable(
    Iterable.filterMap(String.matchAll(/[A-Za-z0-9_-]+/gu)(value), (match) => {
      const run = match[0];
      const beginning = Option.getOrThrow(Option.fromUndefinedOr(match.index));
      const end = beginning + run.length;
      if (beginning < covered || value[end] !== ".") return Result.failVoid;
      const whole = headerOf(run);
      const offset = Option.isSome(whole) ? Option.some(0) : String.indexOf("eyJ")(run);
      if (Option.isNone(offset)) return Result.failVoid;
      const header = Option.isSome(whole) ? whole : headerOf(String.slice(offset.value)(run));
      const order = Option.exists(header, ({ enc }) => enc !== undefined)
        ? [encrypted, signed]
        : [signed, encrypted];
      return Option.match(
        Array.findFirst(order, (suffix) => {
          suffix.lastIndex = end;
          return suffix.test(value) ? Option.some(suffix.lastIndex) : Option.none();
        }),
        {
          onNone: () => Result.failVoid,
          onSome: (stop) => {
            covered = stop;
            return Result.succeed({ start: beginning + offset.value, end: stop, kind: "jwt" });
          },
        },
      );
    }),
  );
};

const literalMatcher = (secret: string, kind: string) => {
  const pattern = new RegExp(`(?=${Rx.escape(secret)})`, "gu");
  return (value: string) =>
    Array.map(Array.fromIterable(String.matchAll(pattern)(value)), (match) => {
      const start = Option.getOrThrow(Option.fromUndefinedOr(match.index));
      return { start, end: start + secret.length, kind };
    });
};

/** Return the whole redacted session or one location-only error. No input or secret is attached to errors. */
export const redact = (
  jsonl: string,
  secrets: RedactionSecrets,
  format: "jsonl" | "json" = "jsonl",
) =>
  Effect.suspend(() => {
    const env = Array.dedupe(
      Array.appendAll(
        Array.filter(secrets.env, (value) => value.length >= 8),
        Array.filter(secrets.credentials, String.isNonEmpty),
      ),
    );
    const deny = Array.dedupe(Array.filter(secrets.deny, String.isNonEmpty));
    const literals = Array.appendAll(
      Array.map(env, (s) => literalMatcher(s, "env")),
      Array.map(deny, (s) => literalMatcher(s, "deny")),
    );
    let redactions: Readonly<Record<string, number>> = {};
    const lines = format === "json" ? [jsonl] : String.split("\n")(jsonl);
    return Effect.forEach(lines, (line, index) =>
      Effect.try({
        try: () => {
          if (format === "jsonl" && String.isEmpty(line) && index === Array.length(lines) - 1)
            return line;
          decodeLine(line);
          // Work on each decoded JSON string while preserving numbers and other JSON lexemes.
          return /("(?:[^"\\]|\\[\s\S])*")(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/gu[
            Symbol.replace
          ](line, (raw: string, quoted?: string, colon?: string) => {
            if (Predicate.isUndefined(quoted)) {
              if (Array.some(literals, (match) => Array.isArrayNonEmpty(match(raw))))
                throw new Error("secret in scalar");
              return raw;
            }
            const value = decodeString(quoted);
            const spans = Array.sortWith(
              Array.appendAll(
                Array.flatMap(patterns, ([kind, pattern]) =>
                  Array.map(Array.fromIterable(String.matchAll(pattern)(value)), (m) => {
                    if (kind === "pem" && !String.endsWith(`-----END ${m[1]}-----`)(m[0]))
                      throw new Error("unterminated private key");
                    return {
                      start: Option.getOrThrow(Option.fromUndefinedOr(m.index)),
                      end: Option.getOrThrow(Option.fromUndefinedOr(m.index)) + m[0].length,
                      kind,
                    };
                  }),
                ),
                Array.appendAll(
                  jwtSpans(value),
                  Array.flatMap(literals, (match) => match(value)),
                ),
              ),
              (s: Span) => s.start,
              Order.Number,
            );
            if (Array.isArrayEmpty(spans)) return raw;
            // Rewriting secret-bearing object keys could silently collapse distinct fields.
            if (colon !== undefined) throw new Error("secret in key");
            const merged: Array<Span> = [];
            // Equal starts prefer credential patterns, then environment values, then the deny list.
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
          });
        },
        catch: () => new RedactionError({ line: index + 1 }),
      }),
    ).pipe(Effect.map((clean) => ({ log: Array.join(clean, "\n"), redactions })));
  });
