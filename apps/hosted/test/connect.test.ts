import { env } from "cloudflare:workers";
import { Document } from "@prddd/contract/hosted";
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

it.effect("the token endpoint answers pending before a decision and denied after a deny", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("device-pending"));
    const TokenError = Schema.Struct({ error: Schema.String });
    const code = post("/api/auth/device/code", { client_id: "cairn-cli" }).pipe(
      Effect.flatMap(answerOf(Grant)),
      Effect.map((r) => r.body),
    );
    const poll = (grant: typeof Grant.Type) =>
      post("/api/auth/device/token", {
        client_id: "cairn-cli",
        device_code: grant.device_code,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }).pipe(Effect.flatMap(answerOf(TokenError)));
    const waiting = yield* code;
    const pending = yield* poll(waiting);
    expect([pending.status, pending.body.error]).toEqual([400, "authorization_pending"]);
    const refused = yield* code;
    const claimed = yield* send(
      "/api/auth/device?user_code=" + encodeURIComponent(refused.user_code),
      { cookie: owner.cookie },
    );
    expect(claimed.status).toBe(200);
    const denied = yield* post(
      "/api/auth/device/deny",
      { userCode: refused.user_code },
      owner.cookie,
    );
    expect(denied.status).toBe(200);
    const answer = yield* poll(refused);
    expect([answer.status, answer.body.error]).toEqual([400, "access_denied"]);
  }),
);

it.effect(
  "the consent page leaves the code for the person to type, whatever its address says",
  () =>
    Effect.gen(function* () {
      const page = yield* send("/device?user_code=PHISHED1");
      const html = yield* Effect.promise(() => page.text());
      const script = yield* send("/device/consent.js").pipe(
        Effect.flatMap((response) => Effect.promise(() => response.text())),
      );
      expect(html).not.toContain("PHISHED1");
      expect(script).not.toContain("location");
      expect(script).not.toContain("searchParams");
    }),
);

it.effect("the consent page answers a code that does not verify as a code to check", () =>
  Effect.gen(function* () {
    const script = yield* send("/device/consent.js").pipe(
      Effect.flatMap((response) => Effect.promise(() => response.text())),
    );
    // Only a request that fails to arrive may reach the catch that says Cairn could not be reached.
    expect(script).not.toContain("throw");
    expect(script).toContain("Check the code in the terminal and try again.");
  }),
);

it.effect("records only a signed-in editor's credential-free repository location", () =>
  Effect.gen(function* () {
    yield* migrate;
    const owner = yield* signIn(address("connecting-owner"));
    const visitor = yield* signIn(address("connecting-visitor"));
    const { body: doc } = yield* post(
      "/api/workspaces/" + owner.workspaceId + "/documents",
      { clientId: "connection-test", markdown: "# Document" },
      owner.cookie,
    ).pipe(Effect.flatMap(answerOf(Document)));
    const path = "/api/documents/" + doc.id + "/connection";
    const remoteUrl = "https://example.test/team/project.git";
    const denied = yield* post(path, { remoteUrl }, visitor.cookie);
    expect([403, 404]).toContain(denied.status);
    const unsafe = yield* post(
      path,
      { remoteUrl: "https://person:private@example.test/team/project.git" },
      owner.cookie,
    );
    expect(unsafe.status).toBe(400);
    const response = yield* post(path, { remoteUrl }, owner.cookie);
    expect(response.ok).toBe(true);
    const row = yield* Effect.promise(() =>
      env.DB.prepare("select remote_url,connected_by from connections where document_id=?")
        .bind(doc.id)
        .first(),
    );
    expect(row).toEqual({ remote_url: remoteUrl, connected_by: owner.userId });
  }),
);
