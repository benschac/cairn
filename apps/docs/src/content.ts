import { TaskId } from "@prddd/contract";
import { documentOf } from "@prddd/viewer/markdown";
import { buildIndex, fieldOf, search } from "@prddd/viewer/search";
import { Array, Predicate, Schema, String } from "effect";

export const Page = Schema.Struct({
  slug: Schema.String,
  title: Schema.String,
  markdown: Schema.String,
});
export type Page = typeof Page.Type;
const Entry = Schema.Struct({
  slug: Schema.String,
  title: Schema.String,
  blocks: Schema.Array(Schema.String),
});
export const SearchPages = Schema.Array(Entry);
export type SearchPages = typeof SearchPages.Type;

type MarkdownNode =
  | ReturnType<typeof documentOf>["tree"]
  | ReturnType<typeof documentOf>["tree"]["children"][number];
const textOf = (node: MarkdownNode): string =>
  Predicate.hasProperty(node, "value") && Predicate.isString(node.value)
    ? node.value
    : Predicate.hasProperty(node, "children")
      ? Array.join(Array.map(node.children, textOf), "")
      : "";

export const searchPagesOf = (pages: ReadonlyArray<Page>): SearchPages =>
  Array.map(pages, ({ slug, title, markdown }) => ({
    slug,
    title,
    blocks: Array.filter(Array.map(documentOf(markdown).tree.children, textOf), String.isNonEmpty),
  }));

export const matcherOf = (pages: SearchPages) => {
  const index = buildIndex(
    Array.map(pages, (page, i) => ({
      node: { kind: "task", id: TaskId.make(`doc-${i}`) },
      fields: Array.prepend(
        Array.map(page.blocks, (block) => fieldOf("prose", block)),
        fieldOf("title", page.title),
      ),
    })),
  );
  return (query: string) =>
    Array.getSomes(
      Array.map(search(index, query), ({ node }) =>
        Array.get(pages, Number(String.slice(4)(node.id))),
      ),
    );
};
export const pageHref = (slug: string) => `/docs/${slug}/`;

/** Every same-site docs page link must resolve before the static site ships. */
export const brokenPageLinks = (pages: ReadonlyArray<Page>): ReadonlyArray<string> => {
  const routes = Array.map(pages, (p) => pageHref(p.slug));
  const visit = (node: MarkdownNode): ReadonlyArray<string> =>
    node.type === "link" || node.type === "definition"
      ? [node.url]
      : Predicate.hasProperty(node, "children")
        ? Array.flatMap(node.children, visit)
        : [];
  return Array.flatMap(pages, (page) =>
    Array.flatMap(visit(documentOf(page.markdown).tree), (href) => {
      const target = URL.parse(href, `https://docs.invalid${pageHref(page.slug)}`);
      if (target === null) return [`${page.slug}: invalid link ${href}`];
      if (
        target.origin !== "https://docs.invalid" ||
        !String.startsWith("/docs/")(target.pathname) ||
        target.pathname === "/docs/"
      )
        return [];
      const route = String.endsWith("/")(target.pathname) ? target.pathname : `${target.pathname}/`;
      return Array.contains(routes, route) ? [] : [`${page.slug}: missing page ${href}`];
    }),
  );
};
