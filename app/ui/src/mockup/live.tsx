// Public entry points for Brigadier's desktop mockup surfaces (thread row, tab view, tab title lookup).
import { parseMockupTarget } from "../../../shared/mockup";
import type { Item } from "../thread/item";
import { MockupCard } from "./card";
import { useMockupById } from "./store";

export { MockupTab } from "./tab";

export function useMockup(owner: string, target: string) {
  const { id } = parseMockupTarget(target);
  return useMockupById(owner, id);
}

export function LiveMockupRow(item: Extract<Item, { kind: "mockup" }>) {
  return <MockupCard mockup={item.mockup} text={item.text} inherited={item.inherited} />;
}
