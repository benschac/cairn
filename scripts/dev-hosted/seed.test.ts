import assert from "node:assert/strict";
import { test } from "node:test";

import { Array, Effect, Option } from "effect";

import { authOf, callbackOf } from "./env-file.ts";

const authFrom = (...lines: ReadonlyArray<string>) =>
  Effect.runSync(authOf(Option.some(Array.join(lines, "\n"))));

/** A provider's two names, made as the env file makes them. */
const namesOf = (provider: string) =>
  [`${provider}_CLIENT_ID`, `${provider}_CLIENT_SECRET`] as const;
const [GITHUB_ID, GITHUB_SECRET] = namesOf("GITHUB");
const [GOOGLE_ID, GOOGLE_SECRET] = namesOf("GOOGLE");

await test("with no env file, no provider is on", () => {
  const auth = Effect.runSync(authOf(Option.none()));
  assert.deepEqual(auth, { providers: [], credentials: {} });
});

await test("GitHub is on only with both of its values set to something", () => {
  const off = [
    [`${GITHUB_ID}=abc`],
    [`${GITHUB_SECRET}=abc`],
    [`${GITHUB_ID}=`, `${GITHUB_SECRET}=s`],
    [`${GITHUB_ID}=abc`, `${GITHUB_SECRET}="   "`],
    [`${GITHUB_ID}=abc`, `${GITHUB_SECRET}= # nothing yet`],
  ];
  Array.forEach(off, (lines) => assert.deepEqual(authFrom(...lines).providers, []));
  const both = authFrom(`${GITHUB_ID}=abc`, `${GITHUB_SECRET}='def' # my local app`);
  assert.deepEqual(both.providers, ["github"]);
  assert.deepEqual(both.credentials, { [GITHUB_ID]: "abc", [GITHUB_SECRET]: "def" });
});

await test("both providers turn on in the order of the screen, and other lines are ignored", () => {
  const auth = authFrom(
    "# a comment",
    "CLOUDFLARE_API_TOKEN=do-not-read",
    `export ${GOOGLE_ID}=g`,
    `${GOOGLE_SECRET}="h"`,
    `${GITHUB_ID}=a`,
    `${GITHUB_SECRET}=b`,
  );
  assert.deepEqual(auth.providers, ["github", "google"]);
  assert.equal(auth.credentials[GOOGLE_SECRET], "h");
  assert.equal("CLOUDFLARE_API_TOKEN" in auth.credentials, false);
});

await test("the callback is the origin's Better Auth route", () => {
  assert.equal(
    callbackOf("http://localhost:4460", "github"),
    "http://localhost:4460/api/auth/callback/github",
  );
});
