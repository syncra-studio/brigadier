// A CSV or TSV as rows of cells, for both apps' file views.

/** A tab for a .tsv, else what parts the first line most: a comma, a semicolon (as Excel writes in much of Europe) or a tab. */
function divider(text: string, name: string): string {
  if (/\.tsv$/i.test(name)) return "\t";
  const line = text.slice(0, 10_000).split(/[\r\n]/, 1)[0]!.replace(/"[^"]*"/g, "");
  const count = (each: string) => line.split(each).length;
  return [",", ";", "\t"].reduce((best, each) => (count(each) > count(best) ? each : best));
}

/** Its rows, the header first; empty lines left out. A quoted cell may hold the divider, a new line, and `""` for a quote. */
export function parseTable(source: string, name: string): string[][] {
  const text = source.replace(/^\uFEFF/, "");
  const by = divider(text, name);
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0;
  while (at < text.length) {
    let cell = "";
    if (text[at] === '"') {
      at++;
      for (;;) {
        const end = text.indexOf('"', at);
        cell += text.slice(at, end < 0 ? undefined : end);
        at = end < 0 ? text.length : end + 1;
        if (text[at] !== '"') break;
        cell += '"';
        at++;
      }
    }
    const from = at;
    while (at < text.length && text[at] !== by && text[at] !== "\n" && text[at] !== "\r") at++;
    row.push(cell + text.slice(from, at));
    if (text[at] === by) {
      at++;
      // A divider that ends the file still starts one more, empty cell.
      if (at < text.length) continue;
      row.push("");
    } else at += text[at] === "\r" && text[at + 1] === "\n" ? 2 : 1;
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
  }
  return rows;
}

const NUMBER = /^[+(-]{0,3}[$€£¥]?\s?\d[\d.,\s]*%?\)?$/;
/** Whether a column's cells are numbers, which line up at their end. */
export const isNumeric = (cells: readonly string[]): boolean => {
  const filled = cells.filter(Boolean);
  return filled.length > 0 && filled.every((cell) => NUMBER.test(cell.trim()));
};
