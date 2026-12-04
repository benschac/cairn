import { SectionId } from "@prddd/contract";
import type { Anchor, AnchorState, RevisionBody } from "@prddd/contract/hosted";
import {
  Array,
  Match,
  MutableRef,
  Option,
  Predicate,
  Record,
  Result,
  Schema,
  String,
  Struct,
  pipe,
} from "effect";
import type { ListItem, Nodes, Paragraph, PhrasingContent, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

import { headingsOf, linesOf } from "./section-ids.ts";

// How a thread's anchor is matched against a document. The text is the visible text of a
// section's prose blocks, which the viewer's `passageOf` reads from its own parse of the same
// markdown; `apps/viewer/test/anchors-agree.test.ts` holds the two to one answer.

const SECTION_KEYS = ["Implements", "Files", "Depends on", "Defers", "Context"];

const HEADING_ID_PATTERN = /\s*\{#([^\s{}]+)\}\s*$/u;

/** A list item's trailing `{#id}`, or `{#}` asking for one. */
const ITEM_ATTRIBUTE_PATTERN = /\s*\{#([^\s{}]*)\}\s*$/u;

/** A done-when statement's `{#owner#v<n>}` at the end of its text. */
const STATEMENT_ATTRIBUTE_PATTERN = /\s*\{#prd(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+#v[1-9][0-9]*\}\s*$/u;

/** The line that starts a section's or an item's done-when statements. */
const DONE_WHEN_PATTERN = /^\s*Done when:\s*$/u;

/** "Key: " with nothing after it but whitespace; the IDs follow as inline code. */
const KEY_LINE_PATTERN = /^([^:]*): \s*$/u;

const WHITESPACE = /\s+/gu;

const isSectionId = Schema.is(SectionId);

const firstGroup = (pattern: RegExp) => (text: string) =>
  Option.flatMap(String.match(pattern)(text), (match) => Array.get(match, 1));

/** The text of a node and everything under it. */
const textOf = (node: Nodes): string => {
  if (Predicate.hasProperty(node, "value")) {
    return node.value;
  } else if (Predicate.hasProperty(node, "children")) {
    return Array.join(Array.map(node.children, textOf), "");
  } else {
    return "";
  }
};

/** What a node shows on the page: no markup, HTML or link destination. */
const visibleOf = (node: Nodes): string =>
  Match.value(node).pipe(
    Match.withReturnType<string>(),
    Match.discriminators("type")({
      break: () => " ",
      delete: (parent) => visibleIn(parent.children),
      emphasis: (parent) => visibleIn(parent.children),
      image: (image) => Option.getOrElse(Option.fromNullishOr(image.alt), () => ""),
      inlineCode: (code) => code.value,
      link: (parent) => visibleIn(parent.children),
      strong: (parent) => visibleIn(parent.children),
      text: (text) => text.value,
    }),
    Match.orElse(() => ""),
  );

const visibleIn = (nodes: ReadonlyArray<PhrasingContent>): string =>
  Array.join(Array.map(nodes, visibleOf), "");

/** Whether a list item reads as "Key: `id`, `id`", which the page shows as chips. */
const isKeyRow = (item: ListItem): boolean =>
  Array.matchLeft(item.children, {
    onEmpty: () => false,
    onNonEmpty: (paragraph, more) =>
      paragraph.type === "paragraph" && Array.isReadonlyArrayEmpty(more)
        ? Array.matchLeft(paragraph.children, {
            onEmpty: () => false,
            onNonEmpty: (head, rest) =>
              head.type === "text" &&
              Option.exists(firstGroup(KEY_LINE_PATTERN)(head.value), (key) =>
                Array.contains(SECTION_KEYS, key),
              ) &&
              Array.every(
                rest,
                (part) =>
                  part.type === "inlineCode" ||
                  (part.type === "text" && String.trim(part.value) === ","),
              ),
          })
        : false,
  });

/** A list right after a heading whose items are all key rows: it holds no prose. */
const isKeyRowsAfterHeading = (nodes: ReadonlyArray<RootContent>, index: number): boolean =>
  Option.exists(Array.get(nodes, index - 1), (previous) => previous.type === "heading") &&
  Option.exists(
    Array.get(nodes, index),
    (node) => node.type === "list" && node.ordered !== true && Array.every(node.children, isKeyRow),
  );

/** A paragraph that is the line `Done when:` as written, one text whose source is that text. */
const isDoneWhen = (paragraph: Paragraph): boolean =>
  Array.match(paragraph.children, {
    onEmpty: () => false,
    onNonEmpty: ([only, ...rest]) =>
      Array.isReadonlyArrayEmpty(rest) &&
      only.type === "text" &&
      DONE_WHEN_PATTERN.test(only.value) &&
      Option.exists(
        Option.fromNullishOr(only.position),
        ({ end, start }) =>
          Predicate.isNumber(end.offset) &&
          Predicate.isNumber(start.offset) &&
          end.offset - start.offset === String.length(only.value),
      ),
  });

/** A list item's own paragraphs: the ones before its first block of another kind or a `Done when:`. */
const ownParagraphsOf = (node: ListItem): ReadonlyArray<Paragraph> =>
  Array.filterMap(
    Array.takeWhile(
      node.children,
      (child, index) => child.type === "paragraph" && (index === 0 || !isDoneWhen(child)),
    ),
    (child) => (child.type === "paragraph" ? Result.succeed(child) : Result.failVoid),
  );

/** Whether the end of a list item's own text is an item ID or an empty `{#}`. */
const hasItemAttribute = (node: ListItem): boolean =>
  Option.exists(Array.last(ownParagraphsOf(node)), (own) =>
    Option.exists(Array.last(own.children), (last) =>
      last.type === "text"
        ? Option.exists(
            firstGroup(ITEM_ATTRIBUTE_PATTERN)(last.value),
            (id) => String.isEmpty(id) || isSectionId(id),
          )
        : false,
    ),
  );

const stripItemAttribute = (child: PhrasingContent): PhrasingContent =>
  child.type === "text"
    ? Struct.evolve(child, { value: String.replace(ITEM_ATTRIBUTE_PATTERN, "") })
    : child;

/** A list item with the trailing `{#...}` of its child `at` removed, whatever it holds. */
const withoutAttributeAt = (node: ListItem, at: number): ListItem =>
  Struct.evolve(node, {
    children: Array.map((child, index) =>
      index === at && child.type === "paragraph"
        ? Struct.evolve(child, {
            children: (parts) =>
              Array.match(parts, {
                onEmpty: () => parts,
                onNonEmpty: Array.modifyLastNonEmpty(stripItemAttribute),
              }),
          })
        : child,
    ),
  });

/** A list item with its trailing `{#id}` or `{#}` removed from the last of its own paragraphs. */
const strippedItem = (node: ListItem): ListItem =>
  hasItemAttribute(node) ? withoutAttributeAt(node, Array.length(ownParagraphsOf(node)) - 1) : node;

/**
 * The child of a list item that ends in a statement's `{#owner#v<n>}`: the last paragraph before
 * the item's first block of another kind. A standalone `<!-- human -->` comment between its
 * paragraphs does not end the text. The viewer finds it the same way.
 */
const statementParagraphOf = (node: ListItem): Option.Option<number> => {
  const leading = Array.takeWhile(
    node.children,
    (child, index) =>
      child.type === "html" || (child.type === "paragraph" && (index === 0 || !isDoneWhen(child))),
  );
  return Option.filter(
    Array.findLastIndex(leading, (child) => child.type === "paragraph"),
    (index) =>
      Option.exists(
        Array.get(leading, index),
        (child) =>
          child.type === "paragraph" &&
          Option.exists(
            Array.last(child.children),
            (last) => last.type === "text" && STATEMENT_ATTRIBUTE_PATTERN.test(last.value),
          ),
      ),
  );
};

/**
 * A done-when statement as a reader sees it: without its `{#owner#v<n>}`, which the page does not
 * show, so a quote a reader selected matches across it.
 */
const visibleStatement = (node: ListItem): ListItem =>
  strippedItem(
    Option.match(statementParagraphOf(node), {
      onNone: () => node,
      onSome: (at) => withoutAttributeAt(node, at),
    }),
  );

/**
 * The visible texts of the prose blocks in a node: paragraphs and table cells, through lists and
 * quotes. Headings are titles; code, diagrams and HTML are not prose; key rows are chips.
 */
const blocksOf = (node: RootContent): ReadonlyArray<string> =>
  Match.value(node).pipe(
    Match.withReturnType<ReadonlyArray<string>>(),
    Match.discriminators("type")({
      blockquote: (parent) => blocksIn(parent.children),
      list: (parent) => blocksIn(parent.children),
      listItem: (parent) => blocksIn(strippedItem(parent).children),
      paragraph: (paragraph) => [visibleIn(paragraph.children)],
      table: (table) =>
        Array.flatMap(table.children, (row) =>
          Array.map(row.children, (cell) => visibleIn(cell.children)),
        ),
    }),
    Match.orElse(() => []),
  );

/**
 * Whether the node at `index` is a list of done-when statements: the list right after a
 * `Done when:` paragraph, as the line scanner finds them. Its own items are statements; an item
 * anywhere else keeps a statement-shaped `{#...}` as text, as the viewer shows it.
 */
const isStatementList = (nodes: ReadonlyArray<RootContent>, index: number): boolean =>
  Option.exists(Array.get(nodes, index), (node) => node.type === "list") &&
  Option.exists(
    Array.get(nodes, index - 1),
    (previous) => previous.type === "paragraph" && isDoneWhen(previous),
  );

/** The blocks of the node at `index` among its siblings, which say whether it holds key rows or statements. */
const blocksAt = (nodes: ReadonlyArray<RootContent>, index: number): ReadonlyArray<string> =>
  Option.match(Array.get(nodes, index), {
    onNone: () => [],
    onSome: (node) =>
      isKeyRowsAfterHeading(nodes, index)
        ? []
        : node.type === "list" && isStatementList(nodes, index)
          ? Array.flatMap(node.children, (item) => blocksIn(visibleStatement(item).children))
          : blocksOf(node),
  });

const blocksIn = (nodes: ReadonlyArray<RootContent>): ReadonlyArray<string> =>
  Array.flatMap(nodes, (_node, index) => blocksAt(nodes, index));

/** First level-one heading that shows any text, with prddd's optional section marker removed. */
export const firstDocumentTitle = (markdown: string) =>
  Array.findFirst(fromMarkdown(markdown).children, (node) =>
    node.type === "heading" && node.depth === 1
      ? Option.liftPredicate(
          String.trim(String.replace(HEADING_ID_PATTERN, "")(visibleIn(node.children))),
          String.isNonEmpty,
        )
      : Option.none(),
  ).pipe(Option.map(String.slice(0, 200)));

/** A section a heading starts: its `{#id}` when that is a section ID. */
const sectionOf = (heading: Nodes): Option.Option<SectionId> =>
  Option.filter(firstGroup(HEADING_ID_PATTERN)(textOf(heading)), isSectionId);

interface Owned {
  /** None for prose before the document's first section. */
  readonly owner: Option.Option<SectionId>;
  readonly text: string;
}

/** A document's prose, by section and as a whole, each joined as a quote is matched against it. */
interface Parsed {
  readonly bySection: Record.ReadonlyRecord<string, string>;
  readonly whole: string;
}

/** The blocks' visible texts joined with one space, every whitespace run one space. */
const joinedOf = (texts: ReadonlyArray<string>): string =>
  pipe(Array.join(texts, " "), String.replace(WHITESPACE, " "), String.trim);

/**
 * Walks the top level in order: a heading with a section ID owns every block up to the next
 * heading of any level, and a heading without one owns nothing. A section exists when the line
 * scanner that assigns section IDs finds a heading with its ID, so a Setext heading starts none.
 */
const parseOf = (markdown: string): Parsed => {
  const tree = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const [, owned] = Array.mapAccum(
    tree.children,
    Option.none<SectionId>(),
    (owner, node, index): readonly [Option.Option<SectionId>, ReadonlyArray<Owned>] =>
      node.type === "heading"
        ? [sectionOf(node), []]
        : [owner, Array.map(blocksAt(tree.children, index), (text): Owned => ({ owner, text }))],
  );
  const blocks = Array.flatten(owned);
  const owners = Array.groupBy(
    Array.getSomes(
      Array.map(blocks, ({ owner, text }) => Option.map(owner, (id) => ({ id, text }))),
    ),
    ({ id }) => id,
  );
  return {
    bySection: Record.fromIterableWith(
      Array.filter(
        Array.getSomes(
          Array.map(
            headingsOf(linesOf(markdown)),
            Option.flatMap((heading) => heading.id),
          ),
        ),
        isSectionId,
      ),
      (id) => [
        id,
        joinedOf(
          Array.map(
            Option.getOrElse(Record.get(owners, id), () => []),
            ({ text }) => text,
          ),
        ),
      ],
    ),
    whole: joinedOf(Array.map(blocks, ({ text }) => text)),
  };
};

interface Kept {
  readonly markdown: string;
  readonly parsed: Parsed;
}

const kept = MutableRef.make<Option.Option<Kept>>(Option.none());

/**
 * A document's prose, parsed once while its text is the same: every thread of a document is
 * matched against the same current markdown, so only a change to it parses again.
 */
const parsedOf = (markdown: string): Parsed =>
  Option.match(
    Option.filter(MutableRef.get(kept), (last) => last.markdown === markdown),
    {
      onNone: () => {
        const parsed = parseOf(markdown);
        MutableRef.set(kept, Option.some({ markdown, parsed }));
        return parsed;
      },
      onSome: (last) => last.parsed,
    },
  );

/**
 * The visible text of a section's prose in `markdown`, as a quote is matched against it: its
 * blocks joined with one space, whitespace collapsed. None when no heading line carries
 * the section's ID. A `null` section is the whole document: all its prose in order, with what comes
 * before its first section. A nested section's text is its own, as a heading of any level ends the
 * one above.
 */
export const proseOf = (markdown: string, section: Anchor["section"]): Option.Option<string> => {
  const { bySection, whole } = parsedOf(markdown);
  return Option.match(Option.fromNullOr(section), {
    onNone: () => Option.some(whole),
    onSome: (id) => Record.get(bySection, id),
  });
};

const ATTACHED: AnchorState = { state: "attached" };

/** An anchor that no longer holds. `original` is for the server to fill, for a reader who may. */
const changed = (reason: "passage-changed" | "section-missing"): AnchorState => ({
  original: null,
  reason,
  state: "changed",
});

/**
 * Whether a thread's anchor is still attached to the document's current revision of the anchor's
 * kind. An anchor on `current` is attached, and so is a whole-document anchor with no quote. Otherwise
 * its section must still exist in the current markdown, and its quote, when it has one, must still
 * be found in that section's text (see `proseOf`): both holding is attached, and a section that is
 * gone or a quote that is not found is changed, `section-missing` or `passage-changed`. A
 * `changed` answer carries `original: null`; the server fills it for a reader allowed
 * `document.history`. Pure and total: markdown that does not hold the section is an answer, not an
 * error.
 */
export const anchorStateOf = (
  current: Pick<RevisionBody, "id" | "markdown">,
  anchor: Anchor,
): AnchorState =>
  anchor.revision === current.id || (anchor.section === null && anchor.quote === null)
    ? ATTACHED
    : Option.match(proseOf(current.markdown, anchor.section), {
        onNone: () => changed("section-missing"),
        onSome: (prose) =>
          Option.match(Option.fromNullOr(anchor.quote), {
            onNone: () => ATTACHED,
            onSome: (quote) =>
              String.includes(quote)(prose) ? ATTACHED : changed("passage-changed"),
          }),
      });
