import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { redact } from "../src/redact.ts";

const secrets = { env: ["very-secret", "3000"], deny: ["xyz", "abcde", "defgh"] };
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
