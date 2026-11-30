import { HttpApiBuilder } from "effect/http-api";
import { links } from "./links.ts";
import { publicArticle, publicArticleStyle } from "@prddd/viewer/public-article";
import { HostedApi, DocumentId, WorkspaceId } from "@prddd/contract/hosted";
import { decide } from "@prddd/core/policy";
import { D1Client } from "@effect/sql-d1";
import { Array, Context, Effect, Option, Schema, String } from "effect";
import { Headers, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Hex } from "effect/encoding";
import { AccountSettings } from "../auth.ts";
import { directory } from "../d1/directory.ts";
import { publicText, searchRows } from "../d1/search.ts";
import { HostedEnv } from "../env.ts";
import { loadFacts } from "../facts.ts";
import { Principals, currentPrincipal } from "../principal.ts";
import { docPath, discoverPage, escapeHtml, publicHead, unavailable } from "../render/page.ts";
import { withRoom } from "../room/rpc.ts";

const htmlType = "text/html; charset=utf-8";
const html = (body: string, status = 200) =>
  HttpServerResponse.text(body, {
    status,
    contentType: htmlType,
    headers: { "cache-control": "no-store" },
  });
/**
 * A public response (spec.hosted-launch.worker-and-storage, "Caching"): `no-cache` with an `ETag`
 * from the body's hash, and `304` with no body to a client whose copy has that tag.
 */
const revalidated = Effect.fn("revalidated")(function* (body: string, contentType: string) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const digest = yield* Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)),
  );
  const etag = '"' + Hex.encode(new Uint8Array(digest)) + '"';
  const headers = { "cache-control": "no-cache", etag };
  // Weak comparison, as a GET's If-None-Match uses: `*`, or any listed tag with or without `W/`.
  const current = Option.exists(Headers.get(request.headers, "if-none-match"), (validators) =>
    Array.some(String.split(validators, ","), (validator) => {
      const trimmed = String.trim(validator);
      return trimmed === "*" || String.replace(/^W\//u, "")(trimmed) === etag;
    }),
  );
  return current
    ? HttpServerResponse.empty({ status: 304, headers })
    : HttpServerResponse.text(body, { contentType, headers });
});
const page = Effect.gen(function* () {
  const params = yield* HttpRouter.params;
  const id = Schema.decodeUnknownOption(DocumentId)(
    Array.headNonEmpty(String.split(params.doc ?? "", "-")),
  );
  const ws = Schema.decodeUnknownOption(WorkspaceId)(params.ws);
  if (Option.isNone(id) || Option.isNone(ws)) return html(unavailable, 404);
  // A revoked or unknown agent token reads nothing, as it does on the API.
  const resolved = yield* Effect.option(currentPrincipal);
  if (Option.isNone(resolved)) return html(unavailable, 401);
  const principal = resolved.value;
  const requestFacts = loadFacts(principal, {
    document: id.value,
    workspace: ws.value,
    thread: null,
  });
  const { facts, accessEpoch } = yield* requestFacts;
  if (facts.document?.workspaceId !== ws.value || !decide(facts, { _tag: "document.read" }).allowed)
    return html(unavailable, 404);
  const { get } = yield* directory;
  const record = yield* get(id.value);
  if (Option.isNone(record)) return html(unavailable, 404);
  const { ASSETS, ROOMS, CAIRN_SOCIAL_IMAGE } = yield* HostedEnv;
  const { origin } = yield* AccountSettings;
  const shell = yield* Effect.promise(() => ASSETS.fetch(new Request(origin + "/index.html")));
  const render = (head: string, article: string) => {
    const respond = (result: string) =>
      article === "" ? Effect.succeed(html(result)) : revalidated(result, htmlType);
    const rewriter = new HTMLRewriter()
      .on("title", {
        element: (el) => {
          el.remove();
        },
      })
      .on("head", {
        element: (el) => {
          el.append(head + (article === "" ? "" : publicArticleStyle), { html: true });
        },
      })
      .on("body", {
        element: (el) => {
          if (article !== "")
            el.prepend(
              '<div class="public-prd-reader" style="height:100dvh; overflow:auto">' +
                article +
                "</div>",
              { html: true },
            );
        },
      });
    return Effect.promise(() => rewriter.transform(shell).text()).pipe(Effect.flatMap(respond));
  };
  if (record.value.visibility !== "public")
    return yield* render('<meta name="robots" content="noindex">', "");
  const snapshot = yield* withRoom(ROOMS.getByName(id.value), (client) =>
    Effect.gen(function* () {
      const state = yield* client.state();
      const current = yield* Effect.fromOption(
        Array.findFirst(state.revisions, (r) => r.kind === "prd"),
      ).pipe(Effect.orDie);
      const body = yield* client.readRevision({ id: current.id }).pipe(Effect.orDie);
      return { state, body };
    }),
  );
  const outgoing = yield* links({ kind: "anonymous" }, id.value);
  const latest = yield* requestFacts;
  if (
    latest.facts.document?.visibility !== "public" ||
    Option.getOrNull(latest.accessEpoch) !== Option.getOrNull(accessEpoch)
  )
    return html(unavailable, 404);
  const title = record.value.title;
  const article = yield* publicArticle(snapshot.body.markdown, snapshot.state.threads, outgoing);
  const head = publicHead(
    title,
    publicText(snapshot.body.markdown).description,
    origin + docPath(record.value),
    CAIRN_SOCIAL_IMAGE || null,
  );
  return yield* render(head, article);
});

export const PublicRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<
      D1Client.D1Client | HostedEnv | AccountSettings | Principals
    >();
    const run = Effect.provideContext(
      Context.pick(D1Client.D1Client, HostedEnv, AccountSettings, Principals)(context),
    );
    yield* router.add("GET", "/w/:ws/d/:doc", page.pipe(run, Effect.orDie));
    yield* router.add("GET", "/w/:ws/d/:doc/*", page.pipe(run, Effect.orDie));
    const query = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const q = new URL(request.url, "https://local.invalid").searchParams.get("q") ?? "";
      return yield* searchRows(q);
    });
    yield* router.add(
      "GET",
      "/explore",
      query.pipe(
        Effect.flatMap((entries) => revalidated(discoverPage(entries), htmlType)),
        run,
      ),
    );
    yield* router.add(
      "GET",
      "/robots.txt",
      HttpServerResponse.text("User-agent: *\nAllow: /w/\nAllow: /explore\n"),
    );
    yield* router.add(
      "GET",
      "/sitemap.xml",
      Effect.gen(function* () {
        const { origin } = yield* AccountSettings;
        const entries = yield* searchRows("");
        return yield* revalidated(
          '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
            Array.join(
              Array.map(
                entries,
                (e) => "<url><loc>" + escapeHtml(origin + docPath(e)) + "</loc></url>",
              ),
              "",
            ) +
            "</urlset>",
          "application/xml",
        );
      }).pipe(run),
    );
  }),
);

export const PublicDocumentsLive = HttpApiBuilder.group(HostedApi, "publicDocuments", (handlers) =>
  Effect.gen(function* () {
    const db = yield* D1Client.D1Client;
    return handlers.handle("search", ({ query }) =>
      searchRows(query.q ?? "").pipe(Effect.provideService(D1Client.D1Client, db)),
    );
  }),
);
