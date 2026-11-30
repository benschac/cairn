import { Array, Effect, Equal } from "effect";
import type { Frame, Style } from "./frame.ts";
import type { Screen } from "./screen.ts";

const foreground = { red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, grey: 90 };
export const restore = "\x1b[0m\x1b[?25h\x1b[?1049l";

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
    Effect.sync((): Screen => {
      output.write("\x1b[?1049h\x1b[?25l");
      let previous: Frame | undefined;
      return {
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
              bytes += cell.char;
              next = index + 1;
              style = cell.style;
            });
            if (bytes !== "") output.write(bytes);
            previous = frame;
          }),
        leave: Effect.sync(() => {
          output.write(restore);
        }),
      };
    }),
    (screen) => screen.leave,
  );
