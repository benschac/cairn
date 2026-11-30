import { Array, Effect, Schema, String } from "effect";
import { HttpClient, FetchHttpClient } from "effect/http";
import { matcherOf, pageHref, SearchPages } from "./content.ts";

const input = document.querySelector<HTMLInputElement>("#docs-search");
const output = document.getElementById("search-results");
if (input !== null && output !== null) {
  const searchInput = input;
  const results = output;
  const load = Effect.gen(function* () {
    const response = yield* HttpClient.get("/docs/search.json");

    const json = yield* response.json;
    const pages = yield* Schema.decodeUnknownEffect(SearchPages)(json);
    const match = matcherOf(pages);
    searchInput.disabled = false;
    searchInput.addEventListener("input", () => {
      const query = String.trim(searchInput.value);
      results.replaceChildren();
      if (String.isEmpty(query)) return;
      const hits = match(query);
      if (Array.isReadonlyArrayEmpty(hits)) {
        results.textContent = "No matching pages";
        return;
      }
      const list = document.createElement("ul");
      Array.forEach(hits, (page) => {
        const item = document.createElement("li");
        const link = document.createElement("a");
        link.href = pageHref(page.slug);
        link.textContent = page.title;
        item.append(link);
        list.append(item);
      });
      results.append(list);
    });
  });
  load.pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.catch(() =>
      Effect.sync(() => {
        results.textContent = "Search is unavailable. Browse the pages below.";
      }),
    ),
    Effect.runFork,
  );
}
