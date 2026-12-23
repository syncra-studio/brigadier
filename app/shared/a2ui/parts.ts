import { attachmentId, ids, records, scalar, string, type WidgetNode } from "./surface";
import type { WidgetView } from "./use-surface";

export type Figure = { label: string; value: string; delta?: string; /** Which way it went. */ trend?: "up" | "down"; /** Whether that's good. */ tone?: "success" | "destructive" };

export function figureOf(node: WidgetNode, view: WidgetView): Figure {
  const get = (name: string) => view.value(node[name]);
  const [trend, tone] = [get("trend"), get("tone")];
  return {
    label: string(get("label")), value: scalar(get("value")), delta: string(get("delta")),
    trend: trend === "up" || trend === "down" ? trend : undefined, tone: tone === "success" || tone === "destructive" ? tone : undefined,
  };
}

const childrenOf = (node: WidgetNode, view: WidgetView) => ids(view.value(node.children)).flatMap(child => view.nodes.get(child) ?? []);

/** A row or grid of nothing but figures. */
export function figuresOf(node: WidgetNode, view: WidgetView) {
  const nodes = childrenOf(node, view);
  return nodes.length > 0 && nodes.every(each => each.component === "Stat") ? nodes.map(each => figureOf(each, view)) : undefined;
}

/** A row of nothing but buttons; `lead`: one is the main one, so the others are quiet beside it. */
export function buttonsOf(node: WidgetNode, view: WidgetView) {
  const nodes = childrenOf(node, view);
  const buttons = nodes.every(each => each.component === "Button");
  return { buttons, lead: buttons && nodes.some(each => view.value(each.variant) !== "secondary") };
}

export type Moment = { title: string; detail: string; time: string; when: "done" | "current" | "upcoming" };

export const momentsOf = (node: WidgetNode, view: WidgetView) => records(view.value(node.items)).map((event): Moment => ({
  title: string(event.title), time: string(event.time), detail: string(event.description),
  when: event.status === "current" || event.status === "upcoming" ? event.status : "done",
}));

export type Fact = { label: string; value: string; code: boolean };

export const factsOf = (node: WidgetNode, view: WidgetView) => records(view.value(node.items)).map((item): Fact => ({ label: string(item.label), value: scalar(item.value), code: item.code === true }));

/** Tabs shown one at a time: each one's picture, and the parts under it by their ids. */
export const stepsOf = (node: WidgetNode, view: WidgetView) => records(view.value(node.tabs)).map(tab => {
  const child = view.nodes.get(string(tab.child));
  const inside = child?.component === "Column" ? ids(view.value(child.children)) : child ? [child.id] : [];
  const picture = inside.map(each => view.nodes.get(each)).find(each => each?.component === "Image");
  const attachment = attachmentId(view.value(picture?.attachmentId));
  return {
    title: string(tab.title), words: inside.filter(each => !attachment || each !== picture?.id),
    picture: attachment ? { attachment, name: string(view.value(picture?.description)) } : undefined,
  };
});
