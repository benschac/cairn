import { Me, newId, randomId, UserId, type WorkspaceId } from "@prddd/contract/hosted";
import { expect } from "@effect/vitest";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Array, Effect, Layer, Ref, Schema, String } from "effect";
import { HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";
import { AccountSettings } from "../src/auth.ts";
import { HostedEnv } from "../src/env.ts";
import { ReportedFailures } from "../src/http/reported-failures.ts";
import { Routes } from "../src/http/routes.ts";
import { Mailer, type Mail } from "../src/mailer.ts";
declare global {
  namespace Cloudflare {
    interface Env {
      readonly MIGRATIONS: D1Migration[];
    }
  }
}

export const origin = "https://hosted.test";

export const outbox = Ref.makeUnsafe<ReadonlyArray<Mail>>([]);
export const bindings = HostedEnv.layer(env);
export const web = HttpRouter.toWebHandler(
  Routes.pipe(
    Layer.provide(
      Layer.mergeAll(
        bindings,
        AccountSettings.layer.pipe(Layer.provide(bindings)),
        Mailer.test(outbox),
      ),
    ),
    Layer.provide(ReportedFailures),
  ),
);

export const migrate = Effect.promise(() => applyD1Migrations(env.DB, env.MIGRATIONS));

export const send = (path: string, headers: Record<string, string> = {}) =>
  Effect.promise(() => web.handler(new Request(`${origin}${path}`, { headers })));

/** A JSON `POST` to `path`. */
export const post = (path: string, body: unknown, cookie = "") =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(body).pipe(
    Effect.orDie,
    Effect.flatMap((text) =>
      Effect.promise(() =>
        web.handler(
          new Request(`${origin}${path}`, {
            body: text,
            headers: { "content-type": "application/json", origin, cookie },
            method: "POST",
          }),
        ),
      ),
    ),
  );

/** A response's status and its JSON body decoded with `schema`. */
export const answerOf = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  Effect.fn("answerOf")(function* (response: Response) {
    const body = yield* Effect.promise(() => response.json());
    return { body: yield* Schema.decodeUnknownEffect(schema)(body), status: response.status };
  });

/** A fresh address for each sign-up, so tests that share the database never share a person. */
export const address = (name: string) => `${name}-${randomId("t")}@example.test`;

/** Signs `email` in with a magic link: the session's cookie, the person and their workspace. */
export const signIn = Effect.fn("signIn")(function* (email: string) {
  const asked = yield* post("/api/auth/sign-in/magic-link", { callbackURL: "/", email });
  expect(asked.status).toBe(200);
  const sent = yield* Ref.get(outbox);
  const mail = yield* Effect.fromOption(Array.last(sent));
  const link = yield* Effect.fromOption(
    Array.findFirst(
      String.split(mail.text, "\n"),
      String.startsWith(`${origin}/api/auth/magic-link/verify`),
    ),
  );
  const opened = yield* Effect.promise(() => web.handler(new Request(link)));
  const cookie = Array.join(
    Array.map(opened.headers.getSetCookie(), (each) => Array.headNonEmpty(String.split(each, ";"))),
    "; ",
  );
  const { body: me } = yield* Effect.flatMap(send("/api/me", { cookie }), answerOf(Me));
  const personal = yield* Effect.fromOption(Array.head(me.workspaces));
  return { cookie, name: me.user.name, userId: me.user.id, workspaceId: personal.id };
});

export const at = "2026-11-29T00:00:00.000Z";

/** A document in `workspaceId`, private unless asked, that gives members `edit`. */
export const addDocument = Effect.fn("addDocument")(function* (
  workspaceId: WorkspaceId,
  createdBy: UserId,
  visibility: "private" | "public" = "private",
) {
  const sql = yield* SqlClient.SqlClient;
  const id = yield* newId.document;
  yield* sql`insert into documents (id, workspace_id, title, visibility, member_access, current_prd, created_by, created_at, updated_at)
    values (${id}, ${workspaceId}, 'Launch', ${visibility}, 'edit', ${randomId("rev")}, ${createdBy}, ${at}, ${at})`;
  return id;
}, Effect.provide(bindings));
