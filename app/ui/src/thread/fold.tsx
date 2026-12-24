import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { moreWords } from "../../../shared/code";
import { DRAW_WORDS as D } from "../../../shared/draw";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Sheet } from "../components/dialog";
import { TooltipIconButton } from "../components/icon-button";
import { ChevronDown, ChevronUp, Expand } from "../icons";
import { useKept } from "./kept";

/** A block's Full view button, as a drawing's. */
export const FullButton = ({ onClick }: { onClick: () => void }) => (
  <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={onClick}><Expand />{D.large}</Button>
);

/** That button, only its icon on a block that isn't cut (`whole`), and the large view it opens: `children` under its name and `tools`. */
export function FullView({ title, tools, whole, children }: { title: string; tools?: ReactNode; whole?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {whole ? <TooltipIconButton tooltip={D.large} size="icon-sm" onClick={() => setOpen(true)}><Expand /></TooltipIconButton> : <FullButton onClick={() => setOpen(true)} />}
      <Sheet open={open} onClose={() => setOpen(false)} title={title}>
        <div className="flex h-12 shrink-0 items-center gap-2 ps-5">
          <span className="text-sm font-medium">{title}</span>
          <span className="ms-auto">{tools}</span>
        </div>
        {children}
      </Sheet>
    </>
  );
}

/** A cut block's last row, which shows the rest in place. Find opens it by its `data-kept` (find-hits.ts). */
export const ShowMore = ({ keep, open, onOpen, words }: { keep: string; open: boolean; onOpen: (open: boolean) => void; words: string }) => (
  <button
    type="button"
    aria-expanded={open}
    data-kept={keep}
    onClick={() => onOpen(!open)}
    className="flex h-control-md min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-3 text-xs text-muted-foreground transition-colors hover:bg-fill-subtle hover:text-foreground focus-visible:focus-ring"
  >
    {open ? <ChevronUp className="size-icon-sm" /> : <ChevronDown className="size-icon-sm" />}
    {words}
  </button>
);

/** The most a block takes before it's cut, in rem: as high as cut (`max-h-60`) with its row, so it never shrinks as it's written. */
const MOST = 17;

/** A tall block cut to its top, with a row under it that shows the rest and ends in its `tools`, its Full view last; one that isn't has its `corner`. */
export function Fold({ keep, rows, tools, corner, children }: { keep: string; rows?: number; tools?: ReactNode; corner?: ReactNode; children: ReactNode }) {
  const whole = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useKept(keep);
  useLayoutEffect(() => {
    const box = whole.current!;
    const measure = () => setTall(box.offsetHeight > MOST * parseFloat(getComputedStyle(document.documentElement).fontSize));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  const cut = tall && !open;
  return (
    <div data-look="fold">
      <div data-find-clip={cut || undefined} className={cx("relative", cut && "max-h-60 overflow-hidden")}>
        <div ref={whole}>{children}</div>
        {cut && <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-11.5 bg-linear-to-t from-background" />}
      </div>
      {tall ? (
        <div className="flex items-center border-t border-divider">
          <ShowMore keep={keep} open={open} onOpen={setOpen} words={moreWords(open, rows)} />
          {tools}
        </div>
      ) : corner}
    </div>
  );
}
