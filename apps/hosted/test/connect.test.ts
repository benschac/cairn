import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { address, answerOf, migrate, post, send, signIn } from "./hosted-fixture.ts";
const Grant = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri: Schema.String,
});
it.effect(
  "serves the advertised consent page and issues a CLI session only after human approval",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("device"));
      const { body: grant } = yield* post("/api/auth/device/code", { client_id: "cairn-cli" }).pipe(
        Effect.flatMap(answerOf(Grant)),
      );
      const page = yield* send(new URL(grant.verification_uri).pathname);
      const html = yield* Effect.promise(() => page.text());
      expect(page.status).toBe(200);
      expect(html).toContain("Authorize this computer");
      const verified = yield* send(
        "/api/auth/device?user_code=" + encodeURIComponent(grant.user_code),
        { cookie: owner.cookie },
      );
      expect(verified.status).toBe(200);
      const approved = yield* post(
        "/api/auth/device/approve",
        { userCode: grant.user_code },
        owner.cookie,
      );
      expect(approved.status).toBe(200);
      const { body: session } = yield* post("/api/auth/device/token", {
        client_id: "cairn-cli",
        device_code: grant.device_code,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }).pipe(Effect.flatMap(answerOf(Schema.Struct({ access_token: Schema.NonEmptyString }))));
      expect(session.access_token.length).toBeGreaterThan(0);
    }),
);
