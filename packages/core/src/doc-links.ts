import { SectionId } from "@prddd/contract";
import { DocumentId } from "@prddd/contract/hosted";
import { Array, Option, Record, Schema, String } from "effect";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";

const Destination = Schema.Struct({ target: DocumentId, section: Schema.NullOr(SectionId) });
export type Destination = typeof Destination.Type;
export const docHref = (link: Destination) =>
  `doc:${link.target}${link.section === null ? "" : "#" + link.section}`;
export const parseDocHref = (href: string) =>
  Option.flatMap(String.match(/^doc:([^#]+)(?:#([^#]+))?$/u)(href), (match) =>
    Schema.decodeUnknownOption(Destination)({
      target: match[1],
      section: Option.getOrNull(Option.fromUndefinedOr(match[2])),
    }),
  );

const urls = (node: Nodes, definitions: Readonly<Record<string, string>>): readonly string[] => {
  if (node.type === "link") return [node.url];
  if (node.type === "linkReference")
    return Option.toArray(Record.get(definitions, node.identifier));
  return "children" in node
    ? Array.flatMap(node.children, (child) => urls(child, definitions))
    : [];
};
const text = (node: Nodes): string =>
  "value" in node
    ? node.value
    : "children" in node
      ? Array.join(Array.map(node.children, text), "")
      : "";
/** Each distinct destination and the source heading under which the ordinary Markdown link occurs. */
export const locatedDocLinks = (markdown: string) => {
  const tree = fromMarkdown(markdown);
  const definitions = Record.fromEntries(
    Array.flatMap(tree.children, (node) =>
      node.type === "definition" ? [[node.identifier, node.url] as const] : [],
    ),
  );
  const [, groups] = Array.mapAccum(tree.children, null as SectionId | null, (previous, node) => {
    const section =
      node.type === "heading"
        ? String.match(/\s*\{#([^}]+)\}\s*$/u)(text(node)).pipe(
            Option.flatMap((group) => Schema.decodeUnknownOption(SectionId)(group[1])),
            Option.getOrNull,
          )
        : previous;
    return [
      section,
      Array.map(Array.getSomes(Array.map(urls(node, definitions), parseDocHref)), (link) => ({
        link,
        sourceSection: section,
      })),
    ] as const;
  });
  return Array.dedupeWith(
    Array.flatten(groups),
    (a, b) => docHref(a.link) === docHref(b.link) && a.sourceSection === b.sourceSection,
  );
};
export const docLinksOf = (markdown: string) =>
  Array.dedupeWith(
    Array.map(locatedDocLinks(markdown), (row) => row.link),
    (a: Destination, b: Destination) => docHref(a) === docHref(b),
  );
