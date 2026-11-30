import { Array, Iterable, Struct } from "effect";

export interface Style {
  readonly fg: "green" | "yellow" | "red" | "blue" | "magenta" | "grey" | null;
  readonly bold: boolean;
  readonly dim: boolean;
  readonly inverse: boolean;
}

export const plain: Style = { fg: null, bold: false, dim: false, inverse: false };
export interface Cell {
  readonly char: string;
  readonly style: Style;
}
export interface Frame {
  readonly columns: number;
  readonly rows: number;
  readonly cells: ReadonlyArray<Cell>;
}

export const blank = (columns: number, rows: number): Frame => ({
  columns,
  rows,
  cells:
    columns <= 0 || rows <= 0 ? [] : Array.replicate({ char: " ", style: plain }, columns * rows),
});

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export const put = (
  frame: Frame,
  x: number,
  y: number,
  text: string,
  style: Style,
  width: number,
  unicode = true,
): Frame => {
  const room = Math.min(width, frame.columns - x);
  if (room <= 0 || y < 0 || y >= frame.rows || x < 0) return frame;
  // Control characters from repository text must never become terminal instructions.
  const chars = Array.map(
    Array.fromIterable(Iterable.take(segmenter.segment(text), room + 1)),
    ({ segment }) => (/\p{Cc}/u.test(segment) ? " " : segment),
  );
  const dots = unicode ? ["…"] : Array.replicate(".", Math.min(room, 3));
  const clipped =
    chars.length <= room ? chars : Array.appendAll(Array.take(chars, room - dots.length), dots);
  const cells = Array.copy(frame.cells);
  Array.forEach(clipped, (char, index) => {
    cells[y * frame.columns + x + index] = { char, style };
  });
  return Struct.assign(frame, { cells });
};

export const textOf = (frame: Frame) =>
  frame.rows === 0
    ? []
    : Array.makeBy(frame.rows, (y) =>
        Array.join(
          Array.map(
            Array.take(Array.drop(frame.cells, y * frame.columns), frame.columns),
            (cell) => cell.char,
          ),
          "",
        ),
      );
