import { expect, it } from "@effect/vitest";
import { Effect, Result } from "effect";
import { renderPage } from "../src/page.ts";

const embed = (path: string, origin = "") => {
  const page = {
    slug: "viewer",
    title: "The viewer",
    markdown: `# The viewer\n\n\`\`\`cairn-viewer\n${path}\n\`\`\``,
  };
  return renderPage(page, [page], origin);
};

it.effect("prerenders a titled 640px viewer at its canonical demo path", () =>
  Effect.gen(function* () {
    const html = yield* embed("/section/prd.viewer/");
    expect(html).toContain('src="/section/prd.viewer"');
    expect(html).toContain('height="640"');
    expect(html).toContain('title="Demo viewer at /section/prd.viewer"');
    const dev = yield* embed("/section/prd.viewer", "http://localhost:5173/");
    expect(dev).toContain('src="http://localhost:5173/section/prd.viewer"');
  }),
);
it.effect("names the page and invalid link step and refuses unsafe origins", () =>
  Effect.gen(function* () {
    const bad = yield* Effect.result(embed("/section/prd.viewer/invalid"));
    expect(Result.isFailure(bad) && bad.failure).toContain("viewer: step 1 (invalid)");
    const origin = yield* Effect.result(embed("/section/prd.viewer", "javascript:alert(1)"));
    expect(Result.isFailure(origin) && origin.failure).toContain("VITE_DEMO_ORIGIN");
  }),
);

it.effect("opens the full example on the iframe's configured development origin", () =>
  Effect.gen(function* () {
    const html = yield* embed("/section/prd.viewer", "http://localhost:4310");
    expect(html).toContain('href="http://localhost:4310/section/prd.viewer"');
    expect(html).toContain('src="http://localhost:4310/section/prd.viewer"');
  }),
);
