import { View } from "@effect/ui";
import { Html, HtmlServer } from "@effect/ui/html";
import { Array, Effect, Match, Option, Predicate, Record, Schema, pipe } from "effect";

import { renderMarkdown, type SectionHooks } from "../src/markdown.ts";

export type VNode = View.Element<never>;

/**
 * A builder with no component around it, for rendering markdown to nodes a test reads. Its tags
 * hold no state, so the one a component's view is given serves every render.
 */
export const bare: Html.H<never> = await (async () => {
  const held: Array<Html.H<never>> = [];
  await Effect.runPromise(
    HtmlServer.renderToHtml(
      Html.component({ message: Schema.Never, model: Schema.Struct({}), name: "Builder" }).make({
        init: () => ({}),
        update: () => ({}),
        view: (builder) => {
          held.push(builder);
          return builder.span;
        },
      }),
      {},
    ),
  );
  return Option.getOrThrow(Array.head(held));
})();

export const asElement = (content: View.Content<never>): VNode =>
  Option.getOrThrow(
    Match.value(View.toNode(content)).pipe(
      Match.withReturnType<Option.Option<VNode>>(),
      Match.tag("Element", (element) => Option.some(element)),
      Match.orElse(() => Option.none()),
    ),
  );

/** Renders with a builder and hands back the node tree. */
export const render = (markdown: string, hooks?: SectionHooks<never>): VNode =>
  asElement(renderMarkdown(markdown, bare, hooks));

export const children = (node: VNode): ReadonlyArray<VNode | string> =>
  Array.getSomes(
    Array.map(node.children, (child) =>
      Match.value(child).pipe(
        Match.withReturnType<Option.Option<VNode | string>>(),
        Match.tag("Element", (element) => Option.some(element)),
        Match.tag("Text", ({ text }) => Option.some(text)),
        Match.orElse(() => Option.none()),
      ),
    ),
  );

export const walk = (node: VNode | string): ReadonlyArray<VNode> =>
  Predicate.isString(node) ? [] : Array.prepend(Array.flatMap(children(node), walk), node);

export const textOf = (node: VNode | string): string =>
  Predicate.isString(node) ? node : Array.join(Array.map(children(node), textOf), "");

export const attr = (node: VNode, name: string): unknown =>
  pipe(
    Record.get(node.attrs, name),
    Option.orElse(() => Record.get(node.props, name)),
    Option.getOrUndefined,
  );

export const unsafeMarkupIn = (elements: ReadonlyArray<VNode>) => {
  const unsafe = Array.findFirst(
    elements,
    (element) =>
      Predicate.isNotUndefined(element.props["innerHTML"]) ||
      !Record.isEmptyReadonlyRecord(element.handlers),
  );
  return Option.map(unsafe, (element) => ({
    tag: element.tag,
    props: element.props,
    handlers: element.handlers,
  }));
};
