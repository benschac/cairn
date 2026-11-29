import { itemsOf } from "@prddd/core/items";
import { sectionsOf } from "@prddd/core/sections";
import { statementsOf } from "@prddd/core/statements";
import { MutableRef, Option } from "effect";

export const readPrd = (markdown: string) => {
  const sections = sectionsOf(markdown);
  const items = itemsOf(markdown, sections);
  return { items, sections, statements: statementsOf(markdown, sections, items) };
};

/** A plan rereads its files between steps. Reuse the parse only while the text matches. */
const latest = <A>(parse: (markdown: string) => A) => {
  const last = MutableRef.make(Option.none<{ readonly markdown: string; readonly parsed: A }>());
  return (markdown: string): A =>
    Option.match(
      Option.filter(MutableRef.get(last), (kept) => kept.markdown === markdown),
      {
        onNone: () => {
          const parsed = parse(markdown);
          MutableRef.set(last, Option.some({ markdown, parsed }));
          return parsed;
        },
        onSome: ({ parsed }) => parsed,
      },
    );
};

export const planDocuments = () => ({ prd: latest(readPrd), spec: latest(sectionsOf) });
export type PlanDocuments = ReturnType<typeof planDocuments>;
