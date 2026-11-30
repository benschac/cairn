import { expect, it } from "@effect/vitest";
import { Effect, Schema, String } from "effect";
import { redact } from "../src/redact.ts";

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
