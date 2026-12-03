import { publicText } from "../src/d1/search.ts";
import { Comment, Document, RevisionBody } from "@prddd/contract/hosted";
import { it, expect } from "@effect/vitest";
import { Effect, Schema, String } from "effect";
import { address, answerOf, migrate, origin, post, send, signIn, web } from "./hosted-fixture.ts";

const text = (response: Response) => Effect.promise(() => response.text());
const setVisibility = (id: string, cookie: string, payload: unknown) =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(payload).pipe(
    Effect.orDie,
    Effect.flatMap((body) =>
      Effect.promise(() =>
        web.handler(
          new Request(origin + `/api/documents/${id}/visibility`, {
            method: "PATCH",
            headers: { origin, cookie, "content-type": "application/json" },
            body,
          }),
        ),
      ),
    ),
  );
const comment = (id: string, revision: string, body: string, cookie: string) =>
  post(
    `/api/documents/${id}/threads`,
    {
      anchor: { document: id, on: "prd", revision, section: null, quote: null },
      body,
      clientId: "thread-" + body,
    },
    cookie,
  ).pipe(Effect.flatMap(answerOf(Comment)));
/** A new PRD of a fresh owner. */
const created = Effect.fn("created")(function* (name: string, title: string, markdown: string) {
  const owner = yield* signIn(address(name));
  const doc = (yield* post(
    `/api/workspaces/${owner.workspaceId}/documents`,
    { clientId: name, title, markdown },
    owner.cookie,
  ).pipe(Effect.flatMap(answerOf(Document)))).body;
  return { doc, owner, url: `/w/${owner.workspaceId}/d/${doc.id}` };
});
const publish = (id: string, cookie: string) =>
  setVisibility(id, cookie, { visibility: "public", acknowledged: true });
const tagOf = (html: string, pattern: RegExp) => pattern.exec(html)?.[1];

const long = String.repeat(40)("lapwing ");

it.effect(
  "a signed-out visitor gets a public PRD with its title, social preview, text and comments",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const { doc, owner, url } = yield* created(
        "preview",
        "Tom & Jerry <Plan>",
        "# Plan\n\n" + long + "\n\nSecond paragraph about Kittiwake.\n\n<script>alert(1)</script>",
      );
      yield* comment(doc.id, doc.current.prd, "A *remark* from Curlew", owner.cookie);
      expect((yield* publish(doc.id, owner.cookie)).status).toBe(204);

      const response = yield* send(url + "-tom-jerry-plan");
      expect(response.status).toBe(200);
      const html = yield* text(response);
      expect(html).toContain("<title>Tom &amp; Jerry &lt;Plan&gt;</title>");
      expect(html).toContain('property="og:title" content="Tom &amp; Jerry &lt;Plan&gt;"');
      expect(html).toContain('property="og:type" content="article"');
      expect(html).toContain('property="og:image" content="https://hosted.test/social.png"');
      expect(html).toContain('name="twitter:card" content="summary_large_image"');
      expect(html).toContain(`rel="canonical" href="${origin}${url}-tom-jerry-plan"`);
      expect(html).toContain(`property="og:url" content="${origin}${url}-tom-jerry-plan"`);
      expect(html).not.toContain("noindex");
      // The description is the first paragraph, cut at 160 characters, not the second.
      const description = tagOf(html, /name="description" content="([^"]*)"/u) ?? "";
      expect(description.length).toBe(160);
      expect(String.startsWith("lapwing lapwing")(description)).toBe(true);
      expect(tagOf(html, /property="og:description" content="([^"]*)"/u)).toBe(description);
      // The article and the discussion are in the page, and the viewer's own page is still there.
      expect(html).toContain("<article");
      expect(html).toContain("Second paragraph about Kittiwake.");
      expect(html).toContain("<em>remark</em>");
      expect(html).toContain("Curlew");
      expect(html).not.toContain("<script>alert(1)</script>");
      expect(html).toContain('src="/assets/app.js"');

      // The same PRD is in discovery, search and the sitemap.
      yield* Effect.forEach(
        ["/explore", "/explore?q=kittiwake", "/api/public/documents?q=kittiwake", "/sitemap.xml"],
        (route) =>
          Effect.gen(function* () {
            const surface = yield* send(route).pipe(Effect.flatMap(text));
            expect({
              route,
              listed: String.includes(url)(surface) || String.includes(doc.id)(surface),
            }).toEqual({
              route,
              listed: true,
            });
          }),
      );
    }),
);

it.effect("a private PRD's address gives a signed-out visitor no title, preview or text", () =>
  Effect.gen(function* () {
    yield* migrate;
    const { doc, owner, url } = yield* created(
      "hidden",
      "Nightjar",
      "# Nightjar\n\nSecret Whinchat.",
    );
    yield* comment(doc.id, doc.current.prd, "Hidden Stonechat", owner.cookie);
    const anonymous = yield* send(url);
    expect(anonymous.status).toBe(404);
    const html = yield* text(anonymous);
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain("<title>Not available</title>");
    expect(html).not.toContain("og:");
    expect(html).not.toContain("canonical");
    expect(html).not.toContain("<article");
    yield* Effect.forEach(["Nightjar", "Whinchat", "Stonechat"], (word) =>
      Effect.sync(() => expect(html).not.toContain(word)),
    );
    // Its own owner gets the viewer's page, marked noindex, and none of the document's content.
    const ownerResponse = yield* send(url, { cookie: owner.cookie });
    expect(ownerResponse.status).toBe(200);
    const owned = yield* text(ownerResponse);
    expect(owned).toContain("/assets/app.js");
    expect(owned).toContain('name="robots" content="noindex"');
    expect(owned).not.toContain("og:title");
    expect(owned).not.toContain("<article");
    yield* Effect.forEach(["Nightjar", "Whinchat", "Stonechat"], (word) =>
      Effect.sync(() => expect(owned).not.toContain(word)),
    );
    yield* Effect.forEach(
      ["/explore", "/explore?q=nightjar", "/api/public/documents?q=whinchat", "/sitemap.xml"],
      (route) =>
        Effect.gen(function* () {
          const answer = yield* send(route);
          const surface = yield* text(answer);
          expect({
            route,
            status: answer.status,
            listed: String.includes(doc.id)(surface) || String.includes("Nightjar")(surface),
          }).toEqual({
            route,
            status: 200,
            listed: false,
          });
        }),
    );
  }),
);

it.effect("a PRD made private again is the Not available page on reload and leaves discovery", () =>
  Effect.gen(function* () {
    yield* migrate;
    const { doc, owner, url } = yield* created(
      "recalled",
      "Avocet",
      "# Avocet\n\nBody about Dunlin.",
    );
    expect((yield* publish(doc.id, owner.cookie)).status).toBe(204);
    const live = yield* send(url).pipe(Effect.flatMap(text));
    expect(live).toContain("Dunlin");
    expect((yield* setVisibility(doc.id, owner.cookie, { visibility: "private" })).status).toBe(
      204,
    );
    const reloaded = yield* send(url);
    expect(reloaded.status).toBe(404);
    const html = yield* text(reloaded);
    expect(html).toContain("noindex");
    expect(html).not.toContain("Avocet");
    expect(html).not.toContain("Dunlin");
    yield* Effect.forEach(["/explore", "/api/public/documents?q=dunlin", "/sitemap.xml"], (route) =>
      Effect.gen(function* () {
        const answer = yield* send(route);
        const surface = yield* text(answer);
        expect({
          route,
          status: answer.status,
          listed: String.includes(doc.id)(surface),
        }).toEqual({ route, status: 200, listed: false });
      }),
    );
  }),
);

it.effect(
  "an anonymous reader gets the current PRD of a public document and never an earlier one",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const { doc, owner, url } = yield* created(
        "revised",
        "Godwit",
        "# Godwit\n\nFirst draft Ruff.",
      );
      expect((yield* publish(doc.id, owner.cookie)).status).toBe(204);
      const edit = yield* post(
        `/api/documents/${doc.id}/revisions`,
        {
          kind: "prd",
          clientId: "edit",
          base: doc.current.prd,
          markdown: "# Godwit\n\nSecond draft Knot.",
        },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(RevisionBody)));
      expect(edit.status).toBe(201);
      const html = yield* send(url).pipe(Effect.flatMap(text));
      expect(html).toContain("Second draft Knot.");
      expect(html).not.toContain("First draft Ruff.");
      const earlier = yield* send(`/api/documents/${doc.id}/revisions/${doc.current.prd}`);
      expect(earlier.status).toBe(404);
      const refusal = yield* text(earlier);
      expect(refusal).not.toContain("Ruff");
    }),
);

it.prop(
  "the description of any markdown is at most 160 characters",
  [Schema.String.check(Schema.isMinLength(200))],
  ([markdown]) => {
    expect(publicText(markdown).description.length).toBeLessThanOrEqual(160);
  },
);
