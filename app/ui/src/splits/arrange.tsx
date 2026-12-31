import { cx } from "../components/cx";
import { DropdownMenuItem, DropdownMenuLabel } from "../components/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ChevronUpDown } from "../icons";
import { blocksOf, chatOf, fit, isGroup, panesOf, type Split, type SplitNode } from "../../../shared/splits";
import { drawn, filled, resize } from "./layout";
import { SplitMap } from "./map";

/*
 * A split's layouts to pick from, as pictures in a menu. What they place are its units: each chat's own part of it, or
 * the panes when it's one chat's.
 */

/** A row or column of equal parts, as is what's in it. */
const even = (dir: "row" | "col", ...of: SplitNode[]): SplitNode => fit({ dir, of, sizes: of.map(() => 1) });
const row = (...of: SplitNode[]) => even("row", ...of);
const col = (...of: SplitNode[]) => even("col", ...of);
const evened = (node: SplitNode): SplitNode => (typeof node === "string" ? node : even(node.dir, ...node.of.map(evened)));

/** By how many units there are. */
const LAYOUTS: Record<number, [string, SplitNode][]> = {
  2: [
    ["Side by side", row("a", "b")],
    ["Stacked", col("a", "b")],
  ],
  3: [
    ["Side by side", row("a", "b", "c")],
    ["Stacked", col("a", "b", "c")],
    ["One beside two", row("a", col("b", "c"))],
    ["Two beside one", row(col("a", "b"), "c")],
    ["One over two", col("a", row("b", "c"))],
    ["Two over one", col(row("a", "b"), "c")],
  ],
  4: [
    ["Side by side", row("a", "b", "c", "d")],
    ["Stacked", col("a", "b", "c", "d")],
    ["Two by two", col(row("a", "b"), row("c", "d"))],
    ["One beside three", row("a", col("b", "c", "d"))],
    ["Three beside one", row(col("a", "b", "c"), "d")],
    ["One over three", col("a", row("b", "c", "d"))],
    ["Three over one", col(row("a", "b", "c"), "d")],
  ],
};

/** A layout with one pane for each chat, by its id, where the chat's own stand. */
function outline(node: SplitNode): SplitNode {
  if (typeof node === "string") return chatOf(node);
  const of: SplitNode[] = [];
  const sizes: number[] = [];
  node.of.forEach((each, at) => {
    const one = outline(each);
    if (typeof one === "string" && one === of.at(-1)) sizes[sizes.length - 1]! += node.sizes[at]!;
    else {
      of.push(one);
      sizes.push(node.sizes[at]!);
    }
  });
  return of.length === 1 ? of[0]! : { dir: node.dir, of, sizes };
}

/** `shape` with `units` for its panes, in their order. */
function filledIn(shape: SplitNode, units: SplitNode[]): SplitNode {
  const left = [...units];
  const put = (node: SplitNode): SplitNode => (typeof node === "string" ? left.shift()! : { ...node, of: node.of.map(put) });
  return fit(put(shape));
}

/** A group's chats in the order `chats`, each with its own panes, in the same shape. */
export function reorder(split: Split, chats: string[]): void {
  const blocks = blocksOf(split.layout);
  resize(split, filledIn(outline(split.layout), chats.map((chat) => blocks.find((each) => chatOf(panesOf(each)[0]!) === chat)!)));
}

/** Where the panes stand, whichever: a grid is the same made of rows or of columns. */
const look = (shape: SplitNode) => drawn(shape).panes.map(({ x, y, w, h }) => [x, y, w, h].join()).sort().join(" ");

/** A menu's Arrange: a picture of each layout, the present one marked; for two units, Swap places too. */
export function ArrangeItems({ split }: { split: Split }) {
  const group = isGroup(split);
  const units: SplitNode[] = group ? blocksOf(split.layout) : panesOf(split.layout);
  const shape = group ? outline(split.layout) : split.layout;
  const now = evened(shape);
  const arrange = (to: SplitNode, of = units) => {
    if (filled.get()?.split === split.id) filled.set(null);
    resize(split, filledIn(to, of));
  };
  return (
    <>
      <DropdownMenuLabel variant="heading">Arrange</DropdownMenuLabel>
      <div role="group" aria-label="Arrange" className="grid grid-cols-4 gap-0.5 px-1">
        {LAYOUTS[units.length]?.map(([name, layout]) => {
          const on = look(layout) === look(now);
          return (
            <Tooltip key={name}>
              <TooltipTrigger
                render={<DropdownMenuItem aria-label={name} aria-current={on || undefined} className={cx("justify-center px-2", on && "bg-fill-active svg:text-foreground")} onClick={() => arrange(on ? now : layout)} />}
              >
                <SplitMap layout={layout} />
              </TooltipTrigger>
              <TooltipContent>{name}</TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      {units.length === 2 && (
        <DropdownMenuItem onClick={() => arrange(shape, units.toReversed())}>
          <ChevronUpDown className={cx(typeof shape !== "string" && shape.dir === "row" && "rotate-90")} />
          Swap places
        </DropdownMenuItem>
      )}
    </>
  );
}
