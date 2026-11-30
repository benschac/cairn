import { expect, it } from "@effect/vitest";
import { Array, Effect, Schema, String } from "effect";
import { redact } from "../src/redact.ts";
import encoderFixtures from "./fixtures/redact-encoders.json" with { type: "json" };

const secrets = {
  env: ["very-secret", "3000"],
  credentials: [],
  deny: ["xyz", "abcde", "defgh"],
};
it.effect("rewrites decoded nested strings, reports counts and preserves unrelated JSON", () =>
  Effect.gen(function* () {
    const clean = yield* redact(
      '{"line":["very-\\u0073ecret 3000","abcdefgh xyz"],"big":9007199254740993}\n',
      secrets,
    );
    expect(clean).toEqual({
      log: '{"line":["[REDACTED:env] 3000","[REDACTED:deny] [REDACTED:deny]"],"big":9007199254740993}\n',
      redactions: { env: 1, deny: 2 },
    });
  }),
);
it.effect("recognizes all supported credential families", () =>
  Effect.gen(function* () {
    const encode = Schema.encodeSync(Schema.fromJsonString(Schema.String));
    const text =
      "sk-ant-foo sk-proj-foo ghp_foo AKIA1234567890123456 xoxb-foo Bearer abc.def eyJabc.def.ghi -----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----";
    const clean = yield* redact(encode(text), secrets);
    expect(clean.redactions).toEqual({
      anthropic: 1,
      openai: 1,
      github: 1,
      aws: 1,
      slack: 1,
      bearer: 1,
      jwt: 1,
      pem: 1,
    });
    expect(clean.log).toBe(
      encode(
        "[REDACTED:anthropic] [REDACTED:openai] [REDACTED:github] [REDACTED:aws] [REDACTED:slack] [REDACTED:bearer] [REDACTED:jwt] [REDACTED:pem]",
      ),
    );
  }),
);
it.effect("fails without returning any session or echoing a secret", () =>
  Effect.gen(function* () {
    const bad = yield* Effect.flip(redact('"safe"\nvery-secret', secrets));
    expect(bad.message).toBe("Session redaction failed on line 2");
    const key = yield* Effect.flip(redact('{"very-secret":42}', secrets));
    expect(key.message).toBe("Session redaction failed on line 1");
  }),
);

it.effect("rejects incomplete PEM blocks and sensitive scalars before returning any records", () =>
  Effect.gen(function* () {
    const fragments = yield* Effect.flip(
      redact('"-----BEGIN RSA PRIVATE KEY-----"\n"key bytes"', secrets),
    );
    expect(fragments.line).toBe(1);
    const pin = yield* Effect.flip(
      redact('{"pin":12345678}', { env: ["12345678"], credentials: [], deny: [] }),
    );
    expect(pin.line).toBe(1);
  }),
);
it.effect(
  "handles JWT header whitespace and attributes equal-start literal matches to the environment",
  () =>
    Effect.gen(function* () {
      const input = '"IHsiYWxnIjoiSFMyNTYifQ.e30.sig duplicate"';
      const clean = yield* redact(input, {
        env: ["duplicate"],
        credentials: [],
        deny: ["duplicate"],
      });
      expect(clean).toEqual({
        log: '"[REDACTED:jwt] [REDACTED:env]"',
        redactions: { jwt: 1, env: 1 },
      });
    }),
);

it.effect("redacts Slack app and rotating credentials and the entire encrypted compact value", () =>
  Effect.gen(function* () {
    const clean = yield* redact(
      '"xapp-1-fake-demo xoxe-1-synthetic xoxe.xoxb-1-fixture eyJhbGciOiJkaXIifQ..aXY.Ym9keQ.dGFn"',
      { env: [], credentials: [], deny: [] },
    );
    expect(clean).toEqual({
      log: '"[REDACTED:slack] [REDACTED:slack] [REDACTED:slack] [REDACTED:jwt]"',
      redactions: { slack: 3, jwt: 1 },
    });
  }),
);

it.effect("a long plain run stays unchanged without searching every suffix", () =>
  Effect.gen(function* () {
    const input = '"' + String.repeat(100000)("a") + '"';
    const clean = yield* redact(input, { env: [], credentials: [], deny: [] });
    expect(clean.log).toEqual(input);
  }),
);

it.effect("ends a signed JWT at its signature when dotted words follow it", () =>
  Effect.gen(function* () {
    const clean = yield* redact('"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig.example.com"', {
      env: [],
      credentials: [],
      deny: [],
    });
    expect(clean.log).toBe('"[REDACTED:jwt].example.com"');
  }),
);

const none = { env: [], credentials: [], deny: [] };
const encodeText = Schema.encodeSync(Schema.fromJsonString(Schema.String));

it.effect(
  "leaves words that contain a credential prefix, and keys named with them, unchanged",
  () =>
    Effect.gen(function* () {
      const prose = encodeText(
        "ran task-t1, risk-free, disk-usage, ask-me, flask-ant-demo, laughs_more, ZAKIA1234567890ABCDEF, boxoxb-lid, foxapp-launcher",
      );
      const clean = yield* redact(prose, none);
      expect(clean).toEqual({ log: prose, redactions: {} });
      const key = '{"task-list":1,"risk-ant-x":2,"highs_x":3}';
      const keyed = yield* redact(key, none);
      expect(keyed).toEqual({ log: key, redactions: {} });
    }),
);

const Word = Schema.NonEmptyArray(Schema.Literals(["a", "k", "s", "Z", "x", "0", "9"]));
const Prefix = Schema.Literals(["sk-", "sk-ant-", "ghp_", "github_pat_", "AKIA", "xoxb-", "xapp-"]);
it.prop(
  "a credential prefix that starts inside a word is not a credential",
  { word: Word, prefix: Prefix },
  ({ word, prefix }) => {
    const text = encodeText(Array.join(word, "") + prefix + "ABCDEFGHIJKLMNOP1234");
    expect(Effect.runSync(redact(text, none))).toEqual({ log: text, redactions: {} });
  },
);

it.effect("redacts the whole of a span that lies inside an earlier one", () =>
  Effect.gen(function* () {
    const clean = yield* redact('"abcdefghij-tail and more"', {
      env: ["abcdefghij-tail"],
      credentials: [],
      deny: ["cdefgh"],
    });
    expect(clean).toEqual({ log: '"[REDACTED:env] and more"', redactions: { env: 1 } });
  }),
);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
/** Each UTF-16 code unit of a character as a backslash, `u` and four lowercase hex digits. */
const unitEscapes = (char: string) =>
  Array.join(
    Array.map(
      Array.getSomes(Array.makeBy(String.length(char), (index) => String.charCodeAt(char, index))),
      (unit) => "\\u" + String.padStart(4, "0")(unit.toString(16)),
    ),
    "",
  );
/** Rewrite each character of a JSON text that matches the pattern as its code unit escapes. */
const escapeMatching = (pattern: RegExp) => (json: string) =>
  Array.join(
    Array.map(Array.fromIterable(json), (char) => (pattern.test(char) ? unitEscapes(char) : char)),
    "",
  );
/** Go's encoder also writes the ampersand, the angle brackets and U+2028 and U+2029 as escapes. */
const encodeGo = (value: unknown) => escapeMatching(/[&<>\u{2028}\u{2029}]/u)(encodeJson(value));
/** Python's encoder writes every character outside printable ASCII as code unit escapes. */
const encodePython = (value: unknown) => escapeMatching(/[^\x20-\x7e]/u)(encodeJson(value));
const encoders = { json: encodeJson, go: encodeGo, python: encodePython };
type Encoder = keyof typeof encoders;
const readOutput = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ output: Schema.String })),
);
/** Wrap a value in one {"output": ...} document per encoder, innermost first, inside a JSON line. */
const nest = (value: string, inner: ReadonlyArray<Encoder>) =>
  encodeJson({
    output: Array.reduce(inner, value, (text, name) => encoders[name]({ output: text })),
  });
/** Read the innermost output back through every document. */
const unnest = (line: string, inner: ReadonlyArray<Encoder>) =>
  Array.reduce(Array.prepend(inner, "json"), line, (text) => readOutput(text).output);
const redactNested = (secret: string, inner: ReadonlyArray<Encoder>) =>
  Effect.map(
    redact(nest(secret, inner), { env: [secret], credentials: [], deny: [] }),
    ({ log, redactions }) => ({ inner: unnest(log, inner), redactions }),
  );

it.effect("redacts an environment value that a nested document escaped once or twice", () =>
  Effect.gen(function* () {
    const cases: ReadonlyArray<readonly [string, ReadonlyArray<Encoder>]> = [
      ['ab"cdefgh', ["json"]],
      ["C:\\secret\\pass1", ["json"]],
      ["p&ssw0rd!x", ["go"]],
      ["line one\nline two", ["json"]],
      ['q"<uote>&x', ["json", "go"]],
      ['q"<uote>&x', ["go", "json"]],
      ['q"<uote>&x', ["json", "json"]],
    ];
    const results = yield* Effect.forEach(cases, ([secret, inner]) => redactNested(secret, inner));
    expect(results).toEqual(
      Array.map(cases, () => ({ inner: "[REDACTED:env]", redactions: { env: 1 } })),
    );
  }),
);

it.effect("redacts a non-ASCII environment value that Python's encoder escaped", () =>
  Effect.gen(function* () {
    const astral = "key-\u{1f511}-value";
    const values = ["p\u{e4}ssw\u{f6}rd-x", astral];
    const nestings: ReadonlyArray<ReadonlyArray<Encoder>> = [
      ["python"],
      ["python", "python"],
      ["json", "python"],
      ["python", "json"],
    ];
    const cases = Array.cartesian(values, nestings);
    const lines = Array.map(cases, ([secret, inner]) => nest(secret, inner));
    // The line holds the secret only as escapes, as Python wrote it.
    expect(
      Array.some(lines, (line) => Array.some(values, (secret) => String.includes(secret)(line))),
    ).toBe(false);
    // A character outside the basic plane is written as its two surrogates.
    expect(String.length(unitEscapes("\u{1f511}"))).toBe(12);
    expect(String.includes(unitEscapes("\u{1f511}"))(encodePython(astral))).toBe(true);
    const results = yield* Effect.forEach(cases, ([secret, inner]) => redactNested(secret, inner));
    expect(results).toEqual(
      Array.map(cases, () => ({ inner: "[REDACTED:env]", redactions: { env: 1 } })),
    );
  }),
);

it.effect.prop(
  "a secret is redacted however its document was encoded inside the line",
  {
    secret: Schema.String.check(Schema.isMinLength(8)),
    inner: Schema.Array(Schema.Literals(["json", "go", "python"])).check(Schema.isMaxLength(2)),
  },
  ({ secret, inner }) =>
    Effect.map(redactNested(secret, inner), (clean) => {
      expect(String.includes(secret)(clean.inner)).toBe(false);
      expect(String.startsWith("[REDACTED:")(clean.inner)).toBe(true);
    }),
);

const credentials: ReadonlyArray<readonly [string, string]> = [
  ["anthropic", "sk-ant-abc123"],
  ["openai", "sk-proj-abc123"],
  ["github", "ghp_abc123"],
  ["github", "github_pat_abc123"],
  ["aws", "AKIA1234567890123456"],
  ["slack", "xoxb-abc123"],
  ["bearer", "Bearer abc.def"],
  ["jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig"],
];
/** Characters a JSON encoder writes as an escape that ends in a letter or a hex digit. */
const separators = ["\n", "\r", "\t", "\b", "\f", "\u{1}", "<"];
const levels: ReadonlyArray<ReadonlyArray<Encoder>> = [
  ["json"],
  ["json", "json"],
  ["go"],
  ["go", "json"],
];

it.effect("redacts a credential that follows an escape in a nested document", () =>
  Effect.gen(function* () {
    const cases = Array.flatMap(credentials, ([kind, credential]) =>
      Array.flatMap(separators, (separator) =>
        Array.map(levels, (inner) => ({
          text: "line one" + separator + credential,
          expected: "line one" + separator + `[REDACTED:${kind}]`,
          inner,
        })),
      ),
    );
    const results = yield* Effect.forEach(cases, ({ text, inner }) =>
      Effect.map(redact(nest(text, inner), none), ({ log }) => unnest(log, inner)),
    );
    expect(results).toEqual(Array.map(cases, ({ expected }) => expected));
  }),
);

it.effect("keeps a literal backslash before a secret that starts with an escaped character", () =>
  Effect.gen(function* () {
    const secret = "\nsecretvalue";
    const results = yield* Effect.forEach(levels, (inner) =>
      Effect.map(
        redact(nest("\\" + secret, inner), { env: [secret], credentials: [], deny: [] }),
        ({ log }) => unnest(log, inner),
      ),
    );
    expect(results).toEqual(Array.map(levels, () => "\\[REDACTED:env]"));
  }),
);

/**
 * fixtures/redact-encoders.json was written by the real encoders, Python 3.14's json.dumps and Go
 * 1.25's json.Marshal, both with their defaults. For each secret, `strings` holds json.dumps(s) and
 * json.Marshal(s); `nested` holds the secret wrapped innermost first by each layer of `inner`, a
 * Python layer being json.dumps({"output": text}) and a Go layer json.Marshal(map[string]string{
 * "output": text}) run on the text piped through stdin, for the nestings python, python python, go,
 * go go, go python and python go. Python's json.dump(..., indent=2) wrote the file, then oxfmt.
 */
const Fixtures = Schema.Struct({
  strings: Schema.Array(
    Schema.Struct({ text: Schema.String, python: Schema.String, go: Schema.String }),
  ),
  nested: Schema.Array(
    Schema.Struct({
      secret: Schema.String,
      inner: Schema.Array(Schema.Literals(["python", "go"])),
      document: Schema.String,
    }),
  ),
});
const fixtures = Schema.decodeUnknownSync(Fixtures)(encoderFixtures);

it("writes each fixture string exactly as Python's and Go's encoders wrote it", () => {
  expect(
    Array.map(fixtures.strings, ({ text }) => ({
      text,
      python: encodePython(text),
      go: encodeGo(text),
    })),
  ).toEqual(fixtures.strings);
});

it.effect("redacts a secret from a document written by Python's or Go's own encoder", () =>
  Effect.gen(function* () {
    const results = yield* Effect.forEach(fixtures.nested, ({ secret, inner, document }) => {
      const line = encodeJson({ output: document });
      return Effect.map(
        redact(line, { env: [secret], credentials: [], deny: [] }),
        ({ log, redactions }) => ({
          secret,
          inner,
          read: unnest(line, inner),
          redacted: unnest(log, inner),
          redactions,
        }),
      );
    });
    expect(results).toEqual(
      Array.map(fixtures.nested, ({ secret, inner }) => ({
        secret,
        inner,
        read: secret,
        redacted: "[REDACTED:env]",
        redactions: { env: 1 },
      })),
    );
  }),
);
