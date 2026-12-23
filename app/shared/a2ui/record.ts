import { A2UI_WORDS as W } from "../words";
import { dateTimeText } from "./date-time";
import { sliderText, sliderValues } from "./slider";
import { childIds, eventOf, options, records, sends, string, tree, type WidgetNode } from "./surface";
import type { WidgetView } from "./use-surface";

/** An answered widget, read-only: its inputs as `rows` in plain words, a `heading` over what follows, or a `node` to draw as it is. */
export type RecordPart = { rows: { label: string; value: string }[] } | { heading: string } | { node: string };

const INPUTS = new Set(["CheckBox", "Switch", "RadioGroup", "Select", "SegmentedControl", "Slider", "TextField", "TextArea", "DateTimeInput"]);
const WIDE = new Set(["Grid", "Image", "Table", "LineChart", "BarChart"]);

const acts = (node: WidgetNode, view: WidgetView) =>
  node.component === "Form" || node.component === "Button" || (node.component === "Callout" && string(view.value(node.actionLabel)) !== "" && string(eventOf(node).name) !== "");

/** Whether it has something to fill in or press. */
export const asks = (view: WidgetView, id = "root") => tree(view, id).some(node => INPUTS.has(node.component) || acts(node, view));

/** It asks something and holds nothing that needs the room: drawn as a narrow card. */
export function compact(view: WidgetView) {
  return asks(view) && !tree(view).some(node => WIDE.has(node.component));
}

/** What an input holds, in the words the user saw. */
function inputText(node: WidgetNode, view: WidgetView) {
  const value = view.value(node.value);
  switch (node.component) {
    case "CheckBox":
    case "Switch": return value === true ? W.yes : W.no;
    case "RadioGroup":
    case "Select":
    case "SegmentedControl": return options(view.value(node.options)).find(option => option.value === value)?.label ?? "";
    case "Slider": {
      const range = sliderValues(value, view.value(node.min), view.value(node.max), view.value(node.step));
      return range ? sliderText(range, string(view.value(node.unit))) : "";
    }
    case "DateTimeInput": return dateTimeText(value);
    default: return string(value).trim();
  }
}

function headingOf(node: WidgetNode, view: WidgetView) {
  const { component } = node;
  if (component === "Card" || component === "Section") return string(view.value(node.title)).trim();
  return component === "Title" || (component === "Text" && /^h[123]$/.test(string(view.value(node.variant)))) ? string(view.value(node.text)).trim() : "";
}

/**
 * The record of an answered widget. `source` is the control pressed: only the inputs it sent are rows. `pressed` is its
 * label, there only when the title alone doesn't say what was chosen.
 */
export function recordOf(view: WidgetView, { source, label }: { source?: string; label?: string }): { title: string; pressed: string; parts: RecordPart[] } {
  const all = tree(view);
  const by = all.find(node => node.id === source);
  const parts: RecordPart[] = [];
  let title = "";
  const heading = (text: string) => {
    if (!text) return;
    if (!title && !parts.length) title = text;
    else parts.push({ heading: text });
  };
  const visit = (id: unknown) => {
    const node = typeof id === "string" ? view.nodes.get(id) : undefined;
    if (!node) return;
    if (INPUTS.has(node.component)) {
      if (by && !sends(by, node)) return;
      const row = { label: string(view.value(node.label)).trim() || W.answer, value: inputText(node, view) || W.blank };
      const last = parts.at(-1);
      if (last && "rows" in last) last.rows.push(row);
      else parts.push({ rows: [row] });
      return;
    }
    if (node.component === "Button" || node.component === "Divider") return;
    const inside = tree(view, node.id).slice(1);
    const asks = node.component === "Form" || inside.some(each => INPUTS.has(each.component) || acts(each, view));
    const words = headingOf(node, view);
    if (words && (asks || !inside.length)) heading(words);
    else if (!asks) parts.push({ node: node.id });
    if (!asks) return;
    const folds = records(view.value(node.component === "Tabs" ? node.tabs : node.component === "Accordion" ? node.items : undefined));
    for (const fold of folds) heading(string(fold.title)), visit(fold.child);
    if (!folds.length) for (const child of childIds(node, view.value)) visit(child);
  };
  visit("root");
  title ||= string(view.value(all.find(node => node.component === "Form")?.label)).trim();
  const words = label || (by ? string(view.value(by.component === "Form" ? by.submitLabel : by.component === "Callout" ? by.actionLabel : by.label)).trim() || W.submit : "");
  return {
    title,
    pressed: !title || all.filter(node => acts(node, view)).length > 1 ? words : "",
    // A heading whose controls all went has nothing under it.
    parts: parts.filter((part, at) => !("heading" in part) || (parts[at + 1] !== undefined && !("heading" in parts[at + 1]!))),
  };
}
