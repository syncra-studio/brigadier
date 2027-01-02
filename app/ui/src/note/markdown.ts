import { CodeNode } from "@lexical/code-core";
import { LinkNode } from "@lexical/link";
import { ListItemNode, ListNode } from "@lexical/list";
import {
  $convertFromMarkdownString,
  $convertToMarkdownString,
  BOLD_ITALIC_STAR,
  BOLD_ITALIC_UNDERSCORE,
  BOLD_STAR,
  BOLD_UNDERSCORE,
  CHECK_LIST,
  CODE,
  type ElementTransformer,
  HEADING,
  INLINE_CODE,
  ITALIC_STAR,
  ITALIC_UNDERSCORE,
  LINK,
  type MultilineElementTransformer,
  ORDERED_LIST,
  QUOTE,
  STRIKETHROUGH,
  type TextMatchTransformer,
  type Transformer,
  UNORDERED_LIST,
} from "@lexical/markdown";
import { $createHorizontalRuleNode, $isHorizontalRuleNode, HorizontalRuleNode } from "@lexical/react/LexicalHorizontalRuleNode";
import { HeadingNode, QuoteNode } from "@lexical/rich-text";
import {
  $createTableCellNode,
  $createTableNode,
  $createTableRowNode,
  $isTableCellNode,
  $isTableNode,
  $isTableRowNode,
  TableCellHeaderStates,
  TableCellNode,
  TableNode,
  TableRowNode,
} from "@lexical/table";
import { $isElementNode, $isTextNode, type ElementFormatType, type Klass, type LexicalNode } from "lexical";

import { IMAGE, ImageNode } from "./image";

/**
 * A note's body is plain Markdown on disk. Every block and style the editor offers has a
 * transformer here, so what is typed comes back the same after a save and a reload.
 */

/** Every node a note can hold. */
export const PAGE_NODES: Klass<LexicalNode>[] = [
  HeadingNode, QuoteNode, ListNode, ListItemNode, CodeNode, LinkNode,
  TableNode, TableRowNode, TableCellNode, HorizontalRuleNode, ImageNode,
];

const DIVIDER: ElementTransformer = {
  dependencies: [HorizontalRuleNode],
  export: (node) => ($isHorizontalRuleNode(node) ? "---" : null),
  regExp: /^(?:---|\*\*\*|___)\s?$/,
  replace: (parent, _children, _match, isImport) => {
    const line = $createHorizontalRuleNode();
    if (isImport || parent.getNextSibling() !== null) parent.replace(line);
    else parent.insertBefore(line);
    line.selectNext();
  },
  type: "element",
  triggerOnEnter: true,
};

/** Wraps inner formatted text with `<u>...</u>` inside any outer emphasis tags so sibling tags never cross. */
function wrapUnderline(formatted: string): string {
  const openMatch = /^(\s*(?:\*\*|\*|~~)+)/.exec(formatted);
  const open = openMatch ? openMatch[1]! : "";
  const rest = formatted.slice(open.length);
  let end = rest.length;
  while (end > 0 && /\s/.test(rest[end - 1]!)) end -= 1;
  let closeAt = end;
  const escaped = (pos: number) => {
    let bs = 0;
    for (let i = pos - 1; i >= 0 && rest[i] === "\\"; i -= 1) bs += 1;
    return bs % 2 === 1;
  };
  while (closeAt > 0) {
    if (closeAt >= 2 && (rest.slice(closeAt - 2, closeAt) === "**" || rest.slice(closeAt - 2, closeAt) === "~~") && !escaped(closeAt - 2)) {
      closeAt -= 2;
    } else if (rest[closeAt - 1] === "*" && !escaped(closeAt - 1)) {
      closeAt -= 1;
    } else {
      break;
    }
  }
  const hasClosers = closeAt < end;
  const splitAt = hasClosers ? closeAt : rest.length;
  const mid = rest.slice(0, splitAt);
  const close = rest.slice(splitAt);
  return mid ? `${open}<u>${mid}</u>${close}` : formatted;
}

/** Markdown has no underline of its own; `<u>` is what Markdown viewers show as one. */
const UNDERLINE: TextMatchTransformer = {
  dependencies: [],
  export: (node, _children, exportFormat) =>
    $isTextNode(node) && node.hasFormat("underline") ? wrapUnderline(exportFormat(node, node.getTextContent())) : null,
  importRegExp: /<u>(.+?)<\/u>/i,
  regExp: /<u>(.+?)<\/u>$/i,
  replace: (node, match) => {
    node.setTextContent(match[1] ?? "");
    if (!node.hasFormat("underline")) node.toggleFormat("underline");
    return node;
  },
  trigger: ">",
  type: "text-match",
};

/** A quote's blank line loads as a bare `>`: Lexical trims the space its own QUOTE asks for. */
const PAGE_QUOTE: ElementTransformer = { ...QUOTE, regExp: /^>(?:\s|$)/ };

/** Links that never steal `[alt](url)` from external Markdown images `![alt](https://...)`. */
const SAFE_LINK: TextMatchTransformer = {
  ...LINK,
  importRegExp: new RegExp(`(?<!(?:^|[^\\\\])!)${LINK.importRegExp!.source}`),
  regExp: new RegExp(`(?<!(?:^|[^\\\\])!)${LINK.regExp.source}`),
};

/** Splits a GFM table row into cells (with or without outer pipes), ignoring `|` inside inline code or `\|`. */
function splitTableRow(line: string): string[] {
  let inner = line.trim();
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|")) {
    let bs = 0;
    for (let i = inner.length - 2; i >= 0 && inner[i] === "\\"; i -= 1) bs += 1;
    if (bs % 2 === 0) inner = inner.slice(0, -1);
  }
  const out: string[] = [];
  let start = 0;
  let i = 0;
  while (i < inner.length) {
    const ch = inner[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < inner.length && inner[i + ticks] === "`") ticks += 1;
      const run = "`".repeat(ticks);
      let close = inner.indexOf(run, i + ticks);
      while (close !== -1) {
        const beforeOk = inner[close - 1] !== "`";
        const afterOk = inner[close + ticks] !== "`";
        if (beforeOk && afterOk) break;
        close = inner.indexOf(run, close + 1);
      }
      i = close === -1 ? i + ticks : close + ticks;
      continue;
    }
    if (ch === "|") {
      out.push(inner.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  out.push(inner.slice(start));
  return out;
}

function cells(line: string): string[] {
  return splitTableRow(line).map((cell) =>
    cell
      .trim()
      .replaceAll("\\|", "|")
      .replace(/<br\s*\/?>/gi, "\n")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&"),
  );
}

type Align = "" | "left" | "center" | "right";

function dividerAligns(line: string): Align[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  const parts = splitTableRow(trimmed).map((p) => p.trim());
  if (parts.length === 0) return null;
  const aligns: Align[] = [];
  for (const part of parts) {
    if (!/^:?-+:?$/.test(part)) return null;
    const left = part.startsWith(":");
    const right = part.endsWith(":");
    aligns.push(left && right ? "center" : right ? "right" : left ? "left" : "");
  }
  return aligns;
}

function isTableLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length > 0 && /(?<!\\)\|/.test(trimmed);
}

function $cell(text: string, header: boolean, align: Align): TableCellNode {
  const cell = $createTableCellNode(header ? TableCellHeaderStates.ROW : TableCellHeaderStates.NO_STATUS);
  $convertFromMarkdownString(text, PAGE_TRANSFORMERS, cell);
  if (align) {
    for (const child of cell.getChildren()) {
      if ($isElementNode(child)) child.setFormat(align);
    }
  }
  return cell;
}

function cellAlign(cell: TableCellNode | undefined): string {
  const first = cell?.getFirstChild();
  const fmt: ElementFormatType | "" = $isElementNode(first) ? first.getFormatType() : "";
  if (fmt === "center") return ":---:";
  if (fmt === "right") return "---:";
  if (fmt === "left") return ":---";
  return "---";
}

/** A GitHub-style table: a header row, the `--- | ---` divider (with optional outer pipes and alignment), then the rows. */
const TABLE: MultilineElementTransformer = {
  dependencies: [TableNode, TableRowNode, TableCellNode],
  export: (node) => {
    if (!$isTableNode(node)) return null;
    const tableRows = node.getChildren().filter($isTableRowNode);
    const rows = tableRows.map((row) =>
      row.getChildren().filter($isTableCellNode).map((cell) =>
        $convertToMarkdownString(PAGE_TRANSFORMERS, cell)
          .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
          .replaceAll("\n", "<br>").replaceAll("|", "\\|")));
    const width = Math.max(1, ...rows.map((row) => row.length));
    const headCells = tableRows[0]?.getChildren().filter($isTableCellNode) ?? [];
    const divider = Array.from({ length: width }, (_, at) => cellAlign(headCells[at]));
    const line = (row: string[]) => `| ${Array.from({ length: width }, (_, at) => row[at] ?? "").join(" | ")} |`;
    const [head = [], ...body] = rows;
    return [line(head), line(divider), ...body.map(line)].join("\n");
  },
  regExpStart: /\|/,
  handleImportAfterStartMatch: ({ lines, rootNode, startLineIndex }) => {
    const aligns = dividerAligns(lines[startLineIndex + 1] ?? "");
    if (!aligns) return null;
    let end = startLineIndex + 1;
    while (end + 1 < lines.length && isTableLine(lines[end + 1]!)) end += 1;
    const table = $createTableNode();
    const rows = [cells(lines[startLineIndex]!), ...lines.slice(startLineIndex + 2, end + 1).map(cells)];
    const width = Math.max(aligns.length, ...rows.map((row) => row.length));
    rows.forEach((row, at) => {
      const tableRow = $createTableRowNode();
      for (let column = 0; column < width; column += 1) {
        tableRow.append($cell(row[column] ?? "", at === 0, aligns[column] ?? ""));
      }
      table.append(tableRow);
    });
    rootNode.append(table);
    return [true, end];
  },
  replace: () => false,
  type: "multiline-element",
};

/** Order matters: a checklist item before a bulleted one, the longer emphasis markers first. */
export const PAGE_TRANSFORMERS: Transformer[] = [
  HEADING, PAGE_QUOTE, CHECK_LIST, UNORDERED_LIST, ORDERED_LIST, DIVIDER,
  CODE, TABLE,
  INLINE_CODE, BOLD_ITALIC_STAR, BOLD_ITALIC_UNDERSCORE, BOLD_STAR, BOLD_UNDERSCORE,
  ITALIC_STAR, ITALIC_UNDERSCORE, STRIKETHROUGH,
  UNDERLINE, IMAGE, SAFE_LINK,
];

/** Replaces the editor's content with `markdown`. Call inside an update. */
export function $importPage(markdown: string): void {
  $convertFromMarkdownString(markdown, PAGE_TRANSFORMERS);
}

/** The editor's content as Markdown. Call inside a read or an update. */
export function $exportPage(): string {
  return $convertToMarkdownString(PAGE_TRANSFORMERS);
}
