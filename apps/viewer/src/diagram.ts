import { Effect, Schema, Stream } from "effect";
import { Mount } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { drawDiagram } from "./draw-diagram.ts";
export { drawDiagram } from "./draw-diagram.ts";

import { CODE_BLOCK_CLASS } from "./code.ts";
import { Message } from "./message.ts";

/** What painting a diagram needs from the element it paints, so the choice can be tested without a DOM. */
export interface DiagramHost {
  /** The width the diagram has to fit. */
  readonly width: number;
  readonly showSvg: (svg: string) => void;
  /** A diagram that cannot be drawn shows its source and the reason. */
  readonly showSource: (source: string, reason: string) => void;
}

/** Draws the diagram on the host, or shows its source and why it failed. */
export const paintDiagram = (host: DiagramHost, source: string): Effect.Effect<void> =>
  Effect.match(drawDiagram(source, host.width), {
    onFailure: (reason) => host.showSource(source, reason),
    onSuccess: host.showSvg,
  });

/**
 * The element's DOM. The SVG is Pele's escaped output; the source and the reason go in as text.
 * This is the one place Mermaid's output becomes DOM, and only a Mount reaches it.
 */
const hostOf = (element: Element): DiagramHost => ({
  showSource: (source, reason) => {
    const { ownerDocument: document } = element;
    const note = document.createElement("p");
    note.setAttribute("role", "alert");
    note.textContent = `The diagram could not be drawn: ${reason}`;
    const code = document.createElement("code");
    code.textContent = source;
    const pre = document.createElement("pre");
    pre.className = CODE_BLOCK_CLASS;
    pre.append(code);
    element.replaceChildren(note, pre);
  },
  showSvg: (svg) => {
    element.innerHTML = svg;
  },
  width: element.clientWidth,
});

/**
 * Draws the diagram into the element once it is in the page, which for a diagram type not loaded
 * yet is a moment after it mounts. Unmounting first interrupts the draw. A diagram changes the
 * height of its pane, which the wires' ResizeObserver sees, so nothing is measured here.
 */
export const drawInElement = (element: Element, source: string) =>
  Stream.fromEffect(
    Effect.as(paintDiagram(hostOf(element), source), Message.CompletedDrawDiagram()),
  );

export const DrawDiagram = Mount.makeStream(
  "DrawDiagram",
  { args: { source: Schema.String } },
  (element: Element, { source }) => drawInElement(element, source),
);

/**
 * Where a Mermaid block goes. It has no children: the Mount owns what is inside it. A Mount runs
 * once, when its element is inserted, and its args are fixed then, so the element is keyed by the
 * diagram's `key`: a changed diagram gets a new element and is drawn again, instead of the old
 * element keeping the old drawing.
 */
export const diagramView = (h: Html.H<Message>, source: string, key: string) =>
  h.div
    .key(key)
    .attr("data-diagram", "")
    // Pele's colours are light only.
    .class("diagram light-only")
    .onMount(DrawDiagram({ source }));
