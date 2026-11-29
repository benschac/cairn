import { itemsOf, sectionsOf, statementsOf } from "@cairn/core";

export const readPrd = (markdown: string) => {
  const sections = sectionsOf(markdown);
  const items = itemsOf(markdown, sections);
  return { items, sections, statements: statementsOf(markdown, sections, items) };
};

/** A plan rereads its files between steps. Reuse the parse only while the text matches. */
const latest = <A>(parse: (markdown: string) => A) => {
  let last: { readonly markdown: string; readonly parsed: A } | undefined;
  return (markdown: string): A => {
    if (last?.markdown !== markdown) {
      last = { markdown, parsed: parse(markdown) };
    }
    return last.parsed;
  };
};

export const planDocuments = () => ({ prd: latest(readPrd), spec: latest(sectionsOf) });
export type PlanDocuments = ReturnType<typeof planDocuments>;
