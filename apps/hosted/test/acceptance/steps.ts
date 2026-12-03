import {
  Comment,
  Document,
  MyWorkspace,
  type DocumentId,
  type RevisionId,
  randomId,
} from "@prddd/contract/hosted";
import { expect } from "@effect/vitest";
import { Array, Effect, Ref, Schema, String } from "effect";
import { address, answerOf, origin, outbox, post, signIn, web } from "../hosted-fixture.ts";

/** What the acceptance flows share: the requests a person's browser makes, one step at a time. */

const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

/** A request with `method`: a JSON body when there is one, and the cookie of whoever is signed in. */
export const call = Effect.fn("call")(function* (
  method: string,
  path: string,
  cookie: string,
  body?: unknown,
  extra: Record<string, string> = {},
) {
  const text = body === undefined ? undefined : yield* encodeJson(body).pipe(Effect.orDie);
  return yield* Effect.promise(() =>
    web.handler(
      new Request(origin + path, {
        ...(text === undefined ? {} : { body: text }),
        headers:
          text === undefined
            ? { ...extra, cookie, origin }
            : { ...extra, "content-type": "application/json", cookie, origin },
        method,
      }),
    ),
  );
});

/** A response's status and its body as text. */
export const answered = (response: Response) =>
  Effect.map(
    Effect.promise(() => response.text()),
    (body) => ({ body, status: response.status }),
  );

/** A response's body as text. */
export const textOf = (response: Response) => Effect.promise(() => response.text());

/** A new user's team workspace, made as the sign-in screen's "New workspace" does. */
export const createTeam = Effect.fn("createTeam")(function* (cookie: string, name: string) {
  const made = yield* post("/api/workspaces", { name }, cookie).pipe(
    Effect.flatMap(answerOf(MyWorkspace)),
  );
  expect(made.status).toBeLessThan(300);
  return made.body;
});

/** A PRD in `workspaceId`, written or imported through the directory. */
export const createDocument = Effect.fn("createDocument")(function* (
  workspaceId: string,
  cookie: string,
  input: { readonly clientId: string; readonly markdown?: string; readonly title?: string },
) {
  const made = yield* post(`/api/workspaces/${workspaceId}/documents`, input, cookie).pipe(
    Effect.flatMap(answerOf(Document)),
  );
  expect(made.status).toBe(201);
  return made.body;
});

/** A comment thread on the whole of `revision` of PRD `id`. */
export const startThread = Effect.fn("startThread")(function* (
  id: DocumentId,
  revision: RevisionId,
  body: string,
  cookie: string,
) {
  const started = yield* post(
    `/api/documents/${id}/threads`,
    {
      anchor: { document: id, on: "prd", quote: null, revision, section: null },
      body,
      clientId: randomId("thread"),
    },
    cookie,
  ).pipe(Effect.flatMap(answerOf(Comment)));
  expect(started.status).toBe(200);
  return started.body;
});

/** The token in the last invitation mail. */
const inviteToken = Effect.gen(function* () {
  const sent = yield* Ref.get(outbox);
  const mail = yield* Effect.fromOption(Array.last(sent));
  const matches = yield* Effect.fromOption(String.match(/\/invite\/([a-zA-Z0-9_-]+)/u)(mail.text));
  return yield* Effect.fromOption(Array.get(matches, 1));
});

/**
 * A new person invited to comment on `id`: they sign in with the address the invitation went to and
 * accept it.
 */
export const inviteCommenter = Effect.fn("inviteCommenter")(function* (
  id: DocumentId,
  ownerCookie: string,
  name: string,
) {
  const email = address(name);
  const guest = yield* signIn(email);
  const invited = yield* post(
    `/api/documents/${id}/invitations`,
    { access: "comment", email },
    ownerCookie,
  );
  expect(invited.status).toBe(200);
  const accepted = yield* post(`/api/invitations/${yield* inviteToken}/accept`, {}, guest.cookie);
  expect(accepted.ok).toBe(true);
  return guest;
});
