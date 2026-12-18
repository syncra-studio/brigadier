import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { devOf, type PickedElement } from "./dev";
import type { BrowserBounds } from "./layer";
import { type Designed, designOn, failed, keepPick, type Scroll, takePick } from "./pick";
import type { DesignChange } from "../../../shared/chips";

/** What Design mode edits, in the card's order, with the short name each shows by. */
const FIELDS: readonly { property: string; label: string }[] = [
  { property: "font-size", label: "Size" },
  { property: "font-weight", label: "Weight" },
  { property: "color", label: "Color" },
  { property: "background-color", label: "Fill" },
  { property: "padding", label: "Padding" },
  { property: "margin", label: "Margin" },
  { property: "gap", label: "Gap" },
  { property: "border-radius", label: "Radius" },
  { property: "width", label: "Width" },
  { property: "height", label: "Height" },
];

/** The card's width (theme.css's mockup-note), the most it is estimated tall, and its gap from the element, in pixels. */
const CARD_WIDTH = 294;
const CARD_HEIGHT = 380;
const CARD_GAP = 10;

/** The element being designed: its node, short name, box on screen as it now is, and what describe read of it as it was. */
export type DesignDraft = { node: number; name: string; box: BrowserBounds; scroll: Scroll; picked: Promise<PickedElement> };

const fieldClass = "h-control-xs w-full min-w-0 rounded-control bg-fill px-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:focus-ring";

/** Beside the element, right of it, else left of it, else over its right edge; its top as near the element's as the page lets it. */
function placeOf(at: BrowserBounds, room: BrowserBounds): { left: number; top: number } {
  const right = at.x + at.width + CARD_GAP;
  const left = right + CARD_WIDTH <= room.width ? right : at.x - CARD_GAP - CARD_WIDTH >= 0 ? at.x - CARD_GAP - CARD_WIDTH : Math.max(CARD_GAP, room.width - CARD_WIDTH - CARD_GAP);
  return { left, top: Math.max(CARD_GAP, Math.min(at.y, room.height - CARD_HEIGHT - CARD_GAP)) };
}

/**
 * Design mode's card beside a picked element: its words and look as fields, each change shown live on the page, Reset
 * to put it back, and Add to chat, which sends the element's crop as it now looks with exactly what changed. Closing
 * any other way puts it back.
 */
export function DesignCard({ id, draft, room, zoom, number, onBox, onClose }: { id: string; draft: DesignDraft; room: BrowserBounds; zoom: number; number: number; onBox: (box: BrowserBounds) => void; onClose: () => void }) {
  const [original, setOriginal] = useState<Designed | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [text, setText] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const kept = useRef(false);

  useEffect(() => {
    let gone = false;
    void designOn(id, draft.node).then((read) => {
      if (gone) return;
      setOriginal(read);
      setValues(read.computed);
      setText(read.text);
    }, failed);
    return () => {
      gone = true;
      // Closed without adding: the page goes back to how it was (ending Pick already puts it back in main).
      if (!kept.current && devOf(id).picking) void designOn(id, draft.node, {}, undefined, "restore").catch(() => {});
    };
  }, [id, draft.node]);

  /** What changed from how it was: only the fields the user set to something else. */
  const changesOf = (all: Record<string, string>, words: string | null): DesignChange[] => {
    if (!original) return [];
    const styled = FIELDS.flatMap(({ property }) => {
      const to = all[property]?.trim() ?? "";
      const from = original.computed[property] ?? "";
      return to && to !== from ? [{ property, from, to }] : [];
    });
    return original.text !== null && words !== null && words !== original.text ? [{ property: "text", from: original.text, to: words }, ...styled] : styled;
  };
  const changes = () => changesOf(values, text);

  /** The page takes the whole edit: it goes back to how it was, then takes each change. */
  const apply = (edits: DesignChange[]) => {
    const styles = Object.fromEntries(edits.filter((each) => each.property !== "text").map((each) => [each.property, each.to]));
    return designOn(id, draft.node, styles, edits.find((each) => each.property === "text")?.to);
  };
  const show = (all: Record<string, string>, words: string | null) => void apply(changesOf(all, words)).then((read) => onBox(read.box), () => {});

  const reset = () => {
    if (!original) return;
    setValues(original.computed);
    setText(original.text);
    void designOn(id, draft.node, {}, undefined, "restore").then((read) => onBox(read.box), () => {});
  };

  const { box } = draft;
  const add = async () => {
    const edits = changes();
    kept.current = true;
    onClose();
    try {
      // An edit may have moved or resized it since the last box came back: measured again, as the page has it now.
      const box = edits.length ? await apply(edits).then((read) => read.box, () => draft.box) : draft.box;
      void designOn(id, draft.node, {}, undefined, "keep").catch(() => {});
      const [picked, { crop }] = await Promise.all([draft.picked, takePick(id, null, box, room)]);
      await keepPick(id, { picked, crop }, { box, scroll: draft.scroll, zoom, room }, note.trim(), edits);
    } catch (error) {
      failed(error);
    }
  };

  const stop = { onPointerUp: (event: ReactPointerEvent) => event.stopPropagation(), onPointerDown: (event: ReactPointerEvent) => event.stopPropagation() };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };
  const place = placeOf(box, room);
  const count = changes().length;
  return (
    <div
      {...stop}
      onKeyDown={onKeyDown}
      data-slot="browser-pick-design"
      data-left={place.left}
      data-top={place.top}
      className="note-at pick-note-box glass absolute z-10 flex max-h-full w-mockup-note cursor-auto flex-col gap-2 overflow-y-auto rounded-surface p-3 text-foreground"
    >
      <span className="flex items-center gap-1.5 self-start rounded-control bg-mockup-pin px-1.5 py-0.5 text-2xs font-medium text-primary shadow-mockup-pin">
        <span className="font-bold">{number}</span>
        <span className="font-mono">{draft.name}</span>
      </span>
      {!original ? (
        <span className="text-xs text-muted-foreground">Reading the element…</span>
      ) : (
        <>
          {text !== null && (
            <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
              Text
              <input
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- the card opens because the user picked to edit this
                autoFocus
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  show(values, event.target.value);
                }}
                className={fieldClass}
              />
            </label>
          )}
          <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
            {FIELDS.map(({ property, label }) => (
              <label key={property} className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
                {label}
                <input
                  value={values[property] ?? ""}
                  placeholder={original.computed[property]}
                  onChange={(event) => {
                    // Empty or as it was: the page's own value back.
                    const next = { ...values, [property]: event.target.value };
                    setValues(next);
                    show(next, text);
                  }}
                  className={fieldClass}
                />
              </label>
            ))}
          </div>
          <input aria-label="Note" placeholder="Add a note for the agent…" value={note} onChange={(event) => setNote(event.target.value)} className={fieldClass} />
          <div className="flex items-center justify-end gap-1.5">
            <span className="me-auto text-2xs text-muted-foreground tabular-nums">{count === 1 ? "1 change" : `${count} changes`}</span>
            <Button size="xs" variant="ghost" disabled={count === 0} onClick={reset}>
              Reset
            </Button>
            <Button size="xs" disabled={count === 0 && !note.trim()} onClick={() => void add()}>
              Add to chat
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
