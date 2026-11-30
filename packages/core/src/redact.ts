import {
  Array,
  Effect,
  Iterable,
  Number,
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
  readonly end: number;
  readonly kind: string;
}

/**
 * A credential starts a word: no letter or digit before it, unless that letter or digit ends a
 * JSON escape (a backslash and one of `nrtbf`, or a backslash, `u` and four hex digits) in a
 * nested document, at any level of escaping.
 */
const startOfWord = /(?<![A-Za-z0-9])|(?<=\\(?:[nrtbf]|u[0-9A-Fa-f]{4}))/u.source;
const credential = (body: RegExp) =>
  new RegExp(`(?:${startOfWord})(?:${body.source})`, `g${body.flags}`);
const patterns: ReadonlyArray<readonly [string, RegExp]> = [
  ["pem", /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/gu],
  ["bearer", credential(/Bearer[ \t]+[A-Za-z0-9._~+/=-]+/iu)],
  ["anthropic", credential(/sk-ant-[A-Za-z0-9_-]+/u)],
  ["openai", credential(/sk-(?!ant-)[A-Za-z0-9_-]+/u)],
  ["github", credential(/(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/u)],
  ["aws", credential(/(?:AKIA|ASIA)[A-Z0-9]{16}/u)],
  ["slack", credential(/(?:xox[abeprs]|xapp|xoxe(?:\.xox[abp])?)-[A-Za-z0-9_-]+/u)],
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

/** A string's text after JSON escaping, without its quotes. */
const escapeJson = (text: string) => String.slice(1, -1)(encodeString(text));
/** Each UTF-16 code unit of a character as a backslash, `u` and four lowercase hex digits. */
const unitEscapes = (char: string) =>
  Array.join(
    Array.map(
      Array.getSomes(Array.makeBy(String.length(char), (index) => String.charCodeAt(char, index))),
      (unit) => "\\u" + String.padStart(4, "0")(unit.toString(16)),
    ),
    "",
  );
/**
 * Escape as JSON does, then write each character the pattern matches as the escapes of its code
 * units. No escape JSON writes contains such a character, so none is escaped twice.
 */
const escapeMatching = (pattern: RegExp) => (text: string) =>
  Array.join(
    Array.map(Array.fromIterable(escapeJson(text)), (char) =>
      pattern.test(char) ? unitEscapes(char) : char,
    ),
    "",
  );
/**
 * Go's encoder, by default, also writes the ampersand, the angle brackets, the line separator
 * U+2028 and the paragraph separator U+2029 as escapes. Since Go 1.22 it writes backspace and form
 * feed as `\b` and `\f`, as JSON does.
 */
const escapeGo = escapeMatching(/[&<>\u{2028}\u{2029}]/u);
/**
 * Python's encoder, by default, also writes every character outside printable ASCII, DEL and
 * non-ASCII alike, as the escapes of its UTF-16 code units, a pair of surrogates outside the basic
 * plane. A text of printable ASCII escapes as JSON does.
 */
const escapePython = escapeMatching(/[^\x20-\x7e]/u);
const escapes = [escapeJson, escapeGo, escapePython];
/**
 * The forms a literal takes in a decoded string: as written, and escaped once or twice by a JSON
 * encoder, as when a tool's JSON output is stored in a JSON string. A plain literal has one form,
 * and a printable ASCII literal gains none from Python's encoder.
 */
const formsOf = (secret: string) =>
  Array.dedupe(
    Array.flatten([
      [secret],
      Array.map(escapes, (escape) => escape(secret)),
      Array.map(Array.cartesian(escapes, escapes), ([inner, outer]) => outer(inner(secret))),
    ]),
  );

/**
 * An escaped form starts where an escape can start: after an even run of backslashes, so never at
 * the second half of an escaped backslash.
 */
const escapeBoundary = /(?<=(?:^|[^\\])(?:\\\\)*)/u.source;
/** Each match of a form covers the form's whole length, escapes included. */
const literalMatcher = (secret: string, kind: string) => {
  const forms = Array.map(formsOf(secret), (form) => {
    const boundary = form === secret ? "" : escapeBoundary;
    return [form, new RegExp(`(?=${Rx.escape(form)})${boundary}`, "gu")] as const;
  });
  return (value: string) =>
    Array.flatMap(forms, ([form, pattern]) =>
      Array.map(Array.fromIterable(String.matchAll(pattern)(value)), (match) => {
        const start = Option.getOrThrow(Option.fromUndefinedOr(match.index));
        return { start, end: start + String.length(form), kind };
      }),
    );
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
        Array.filter(secrets.env, (value) => String.length(value) >= 8),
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
            if (Predicate.isNotUndefined(colon)) throw new Error("secret in key");
            // Equal starts prefer credential patterns, then environment values, then the deny list.
            // A span that starts inside the redaction before it extends that redaction and adds no
            // marker; a replacement is never scanned again.
            const [end, starts] = Array.mapAccum(
              spans,
              0,
              (covered, span): readonly [number, Option.Option<readonly [string, string]>] =>
                span.start < covered
                  ? [Number.max(covered, span.end), Option.none()]
                  : [span.end, Option.some([String.slice(covered, span.start)(value), span.kind])],
            );
            const markers = Array.getSomes(starts);
            redactions = Array.reduce(markers, redactions, (counts, [, kind]) =>
              Record.set(counts, kind, Option.getOrElse(Record.get(counts, kind), () => 0) + 1),
            );
            const parts = Array.map(markers, ([prefix, kind]) => `${prefix}[REDACTED:${kind}]`);
            return encodeString(Array.join(parts, "") + String.slice(end)(value));
          });
        },
        catch: () => new RedactionError({ line: index + 1 }),
      }),
    ).pipe(Effect.map((clean) => ({ log: Array.join(clean, "\n"), redactions })));
  });
