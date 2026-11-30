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

const entriesOf = (node: Nodes): readonly (readonly [string, string])[] =>
  node.type === "definition"
    ? [[node.identifier, node.url]]
    : "children" in node
      ? Array.flatMap(node.children, entriesOf)
      : [];
/** CommonMark definitions are global, including nested definitions. The earliest match wins. */
export const definitionsOf = (tree: Nodes) => Record.fromEntries(Array.reverse(entriesOf(tree)));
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
  const definitions = definitionsOf(tree);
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
  return Record.values(
    Record.fromIterableBy(
      Array.flatten(groups),
      (row) =>
        docHref(row.link) + "|" + Option.getOrElse(Option.fromNullOr(row.sourceSection), () => ""),
    ),
  );
};
export const docLinksOf = (markdown: string) =>
  Record.values(
    Record.fromIterableBy(
      Array.map(locatedDocLinks(markdown), (row) => row.link),
      docHref,
    ),
  );
