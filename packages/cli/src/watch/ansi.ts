import { Array, Effect, Equal, Layer } from "effect";
import type { Frame, Style } from "./frame.ts";
import { Screen } from "./screen.ts";

const foreground = { red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, grey: 90 };
export const restore = "\x1b[0m\x1b[?25h\x1b[?1049l";

// A frame cell reserves one column. Preserve known single-column bases with combining
// marks; use a printable fallback for graphemes whose terminal width is uncertain.
const oneColumn =
  /^(?![\p{C}\p{M}])[\x20-\u10ff\u1200-\u1fff\u2010-\u2027\u2190-\u2199\u2500-\u257f○◐⚑✕✓⇡]\p{Mn}*$/u;
const presentation = /[\ufe0f\u20e3]/u;

const sgr = (style: Style, colour: boolean) => {
  const codes = [0];
  if (style.bold) codes.push(1);
  if (style.dim) codes.push(2);
  if (style.inverse) codes.push(7);
  if (colour && style.fg !== null) codes.push(foreground[style.fg]);
  return `\x1b[${Array.join(Array.map(codes, String), ";")}m`;
};

export const ansiScreen = (output: { write(text: string): unknown }, colour: boolean) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      output.write("\x1b[?1049h\x1b[?25l");
      let previous: Frame | undefined;
      return Screen.of({
        draw: (frame) =>
          Effect.sync(() => {
            const redraw = previous?.columns !== frame.columns || previous?.rows !== frame.rows;
            let next = -1;
            let style: Style | undefined;
            let bytes = "";
            Array.forEach(frame.cells, (cell, index) => {
              if (!redraw && Equal.equals(previous?.cells[index], cell)) return;
              const column = index % frame.columns;
              if (next !== index || column === 0)
                bytes += `\x1b[${Math.floor(index / frame.columns) + 1};${column + 1}H`;
              if (!Equal.equals(style, cell.style)) bytes += sgr(cell.style, colour);
              bytes += oneColumn.test(cell.char) && !presentation.test(cell.char) ? cell.char : "?";
              next = index + 1;
              style = cell.style;
            });
            if (bytes !== "") output.write(bytes);
            previous = frame;
          }),
        leave: Effect.sync(() => {
          output.write(restore);
        }),
      });
    }),
    (screen) => screen.leave,
  );

/** The `Screen` on a terminal: entered when the layer is built, left when its scope closes. */
export const AnsiScreen = (output: { write(text: string): unknown }, colour: boolean) =>
  Layer.effect(Screen, ansiScreen(output, colour));
