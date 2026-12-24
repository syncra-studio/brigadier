// What the phone's terminal shows: xterm's buffer as rows of styled runs, in the theme's colours.
import type { IBufferCell, Terminal as Term } from "@xterm/headless";
import { ANSI } from "../../../app/shared/terminal";
import { color, colorOf } from "../theme";

const MAX_LINES = 400;

export type Run = { text: string; color?: string; background?: string; bold: boolean; italic: boolean; underline: boolean; dim: boolean };

// Full 256-colour ANSI table: theme's 16, then 6x6x6 colour cube (16..231), then 24-step grey ramp (232..255).
const CUBE = [0, 95, 135, 175, 215, 255];
const rgbHex = (r: number, g: number, b: number) => `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
const PALETTE: (string | undefined)[] = [
  ...ANSI.map((name) => colorOf(name)),
  ...ANSI.map((name) => colorOf(name.replace("ansi-", "ansi-bright-"))),
  ...Array.from({ length: 216 }, (_, i) => rgbHex(CUBE[Math.floor(i / 36)]!, CUBE[Math.floor(i / 6) % 6]!, CUBE[i % 6]!)),
  ...Array.from({ length: 24 }, (_, i) => {
    const v = 8 + i * 10;
    return rgbHex(v, v, v);
  }),
];

function paint(cell: IBufferCell, fg: boolean): string | undefined {
  if (fg ? cell.isFgDefault() : cell.isBgDefault()) return undefined;
  const value = fg ? cell.getFgColor() : cell.getBgColor();
  if (fg ? cell.isFgRGB() : cell.isBgRGB()) return `#${value.toString(16).padStart(6, "0")}`;
  return PALETTE[value];
}

/** Extracts visible screen + recent scrollback as styled runs, with inverse cursor on the active line. */
export function screenOf(t: Term, cursor: boolean): Run[][] {
  const buffer = t.buffer.active;
  const cell = buffer.getNullCell();
  const total = buffer.baseY + t.rows;
  const from = Math.max(0, total - MAX_LINES);
  const lines: Run[][] = [];
  for (let row = from; row < total; row++) {
    const line = buffer.getLine(row);
    const runs: Run[] = [];
    const onCursorRow = cursor && row === buffer.baseY + buffer.cursorY;
    for (let x = 0; line && x < t.cols; x++) {
      if (!line.getCell(x, cell) || cell.getWidth() === 0) continue;
      let [fg, bg] = [paint(cell, true), paint(cell, false)];
      if (Boolean(cell.isInverse()) !== (onCursorRow && x === buffer.cursorX)) [fg, bg] = [bg ?? color.background, fg ?? color.foreground];
      const bold = Boolean(cell.isBold());
      const italic = Boolean(cell.isItalic());
      const underline = Boolean(cell.isUnderline());
      const dim = Boolean(cell.isDim());
      const last = runs.at(-1);
      if (last && last.color === fg && last.background === bg && last.bold === bold && last.italic === italic && last.underline === underline && last.dim === dim) {
        last.text += cell.getChars() || " ";
      } else {
        runs.push({ text: cell.getChars() || " ", color: fg, background: bg, bold, italic, underline, dim });
      }
    }
    lines.push(runs);
  }
  return lines;
}
