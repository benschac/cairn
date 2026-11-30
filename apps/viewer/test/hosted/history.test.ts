import { Revision, RevisionBody, RevisionId, StaleRevision } from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { Array, Effect, Option, Predicate, Result, Schema, String } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { vi } from "vitest";

import { fetchRevisions, restoreRevision } from "../../src/hosted/api.ts";
import { SaveFailure } from "../../src/hosted/editorModel.ts";

// The history's API calls against a stub server that records what it was sent.

interface Sent {
  readonly body: string;
  readonly method: string;
  readonly url: string;
}

const textOf = (body: unknown): string =>
  Predicate.isUint8Array(body)
    ? new TextDecoder().decode(body)
    : Predicate.isString(body)
      ? body
      : "";

/** A server that answers each request with `reply`, and the requests it got. */
const serving = (reply: () => Response) => {
  const requests: Array<Sent> = [];
  vi.stubGlobal("location", new URL("https://prddd.test/"));
  vi.stubGlobal("fetch", (url: URL | string, options: RequestInit = {}) => {
    requests.push({
      body: Predicate.isNullish(options.body) ? "" : textOf(options.body),
      method: Option.getOrElse(Option.fromNullishOr(options.method), () => "GET"),
      url: `${url}`,
    });
    return Promise.resolve(reply());
  });
  return requests;
};

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const json = (body: unknown, status = 200) =>
  new Response(encodeJson(body), { headers: { "content-type": "application/json" }, status });

const unstubbed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.ensuring(
    effect,
    Effect.sync(() => vi.unstubAllGlobals()),
  );

const running = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
  Effect.provide(effect, FetchHttpClient.layer);

const DOCUMENT = "doc_cccccccccccc";

const encodedRevision = (id: string, number: number) => ({
  at: "2026-11-04T10:00:00.000Z",
  author: { name: "Grace", principal: { kind: "user", userId: "u_grace" } },
  bytes: 4,
  documentId: DOCUMENT,
  hash: String.repeat(64)("a"),
  id,
  kind: "prd",
  number,
  parent: null,
  restoredFrom: null,
});

const kind = Schema.Literals(["prd", "spec"]);

it.effect.prop(
  "the revisions of a kind are asked for with that kind, and read as the server's list",
  [kind],
  ([which]) =>
    unstubbed(
      Effect.gen(function* () {
        const requests = serving(() =>
          json([encodedRevision("rev_bbbbbbbbbbbb", 2), encodedRevision("rev_aaaaaaaaaaaa", 1)]),
        );
        const revisions = yield* running(fetchRevisions(DOCUMENT, which));
        expect(Array.map(revisions, ({ number }) => number)).toEqual([2, 1]);
        expect(revisions[1]).toEqual(
          Schema.decodeUnknownSync(Revision)(encodedRevision("rev_aaaaaaaaaaaa", 1)),
        );
        expect(Array.map(requests, ({ method, url }) => [method, url])).toEqual([
          ["GET", `https://prddd.test/api/documents/${DOCUMENT}/revisions?kind=${which}`],
        ]);
      }),
    ),
);

it.effect.prop(
  "a restore posts the revision, its base and a client ID, and reads the revision it made",
  [RevisionId, RevisionId],
  ([revision, base]) =>
    unstubbed(
      Effect.gen(function* () {
        const made = Schema.decodeUnknownSync(RevisionBody)({
          ...encodedRevision("rev_dddddddddddd", 4),
          markdown: "Text.",
          restoredFrom: revision,
        });
        const requests = serving(() => json(Schema.encodeSync(RevisionBody)(made), 201));
        const returned = yield* running(restoreRevision(DOCUMENT, { base, revision }));
        expect(returned).toEqual(made);
        expect(Array.length(requests)).toBe(1);
        expect(requests[0]?.method).toBe("POST");
        expect(requests[0]?.url).toBe(`https://prddd.test/api/documents/${DOCUMENT}/restore`);
        const body = Schema.decodeUnknownSync(
          Schema.Struct({ base: Schema.String, clientId: Schema.String, revision: Schema.String }),
        )(decodeJson(requests[0]?.body ?? ""));
        expect(body.base).toBe(base);
        expect(body.revision).toBe(revision);
        expect(String.isNonEmpty(body.clientId)).toBe(true);
      }),
    ),
);

it.effect(
  "a restore refused as stale carries the current revision, and any other refusal its reason",
  () =>
    unstubbed(
      Effect.gen(function* () {
        const current = Schema.decodeUnknownSync(RevisionBody)({
          ...encodedRevision("rev_eeeeeeeeeeee", 5),
          markdown: "Theirs.",
        });
        serving(() =>
          json(
            Schema.encodeSync(StaleRevision)(
              Schema.decodeUnknownSync(StaleRevision)({
                code: "stale-revision",
                current: Schema.encodeSync(RevisionBody)(current),
                message: "Someone saved first.",
              }),
            ),
            409,
          ),
        );
        const stale = yield* Effect.result(
          running(
            restoreRevision(DOCUMENT, { base: "rev_aaaaaaaaaaaa", revision: "rev_bbbbbbbbbbbb" }),
          ),
        );
        expect(stale).toEqual(Result.fail(SaveFailure.Stale({ current })));

        serving(() => json({ code: "forbidden", message: "You cannot edit this PRD." }, 403));
        const refused = yield* Effect.result(
          running(
            restoreRevision(DOCUMENT, { base: "rev_aaaaaaaaaaaa", revision: "rev_bbbbbbbbbbbb" }),
          ),
        );
        expect(refused).toEqual(
          Result.fail(SaveFailure.Refused({ message: "You cannot edit this PRD." })),
        );
      }),
    ),
);
