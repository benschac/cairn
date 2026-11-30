// The interactive viewer highlights code fences. The shared renderer also runs in Workers with plain fences.
import type { Html } from "@effect/ui/html";
import type { SectionId } from "@prddd/contract";
import { Struct } from "effect";
import { codeBlockView } from "./code.ts";
import * as renderer from "./markdown-renderer.ts";
export * from "./markdown-renderer.ts";

export const renderMarkdown = <M>(
  markdown: string,
  h: Html.H<M>,
  hooks: renderer.SectionHooks<M> = {},
) => renderer.renderMarkdown(markdown, h, Struct.assign({ codeBlock: codeBlockView }, hooks));
export const renderSection = <M>(
  document: renderer.MarkdownDocument,
  id: SectionId,
  h: Html.H<M>,
  hooks: renderer.SectionHooks<M> = {},
) => renderer.renderSection(document, id, h, Struct.assign({ codeBlock: codeBlockView }, hooks));
