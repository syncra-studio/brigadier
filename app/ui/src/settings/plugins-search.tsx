import { type RefObject, useEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { Segmented } from "../components/segmented";
import { XCircleFilled } from "../icons";
import { MagnifyingGlassSearch } from "../icons/settings";
import type { Show } from "./plugins-nav";

const SHOWS: { value: Show; label: string }[] = [{ value: "all", label: "All" }, { value: "plugin", label: "Plugins" }, { value: "skill", label: "Skills" }, { value: "server", label: "Servers" }];

/** The page's one search and one filter, kept in view as it scrolls; ⌘F and / go to it, Escape empties it first. */
export function SearchBar({ page, query, onQuery, show, onShow, onEnter }: { page: RefObject<HTMLDivElement | null>; query: string; onQuery: (next: string) => void; show: Show; onShow: (next: Show) => void; onEnter: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const list = page.current!;
    const look = () => setStuck(list.scrollTop > 0 && bar.current!.getBoundingClientRect().top <= list.getBoundingClientRect().top);
    list.addEventListener("scroll", look, { passive: true });
    return () => list.removeEventListener("scroll", look);
  }, []);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      // A dialog over the page has the keys.
      const front = [...document.querySelectorAll('[data-slot="dialog-content"]')].pop();
      if (front && !front.contains(field.current)) return;
      const typing = event.target instanceof HTMLElement && event.target.closest("input, textarea");
      if (!(event.key.toLowerCase() === "f" && (event.metaKey || event.ctrlKey)) && !(event.key === "/" && !typing)) return;
      event.preventDefault();
      event.stopPropagation();
      field.current?.focus();
      field.current?.select();
    };
    addEventListener("keydown", keys, true);
    return () => removeEventListener("keydown", keys, true);
  }, []);
  return (
    <div ref={bar} data-search className={cx("sticky top-0 z-10 border-b plugins-inset pt-5 pb-3", stuck ? "border-divider bg-background" : "border-transparent")}>
      <div className="flex min-h-control-lg flex-wrap items-center gap-x-2 rounded-overlay border border-fill-active bg-fill ps-3.5 pe-1.5 has-typing:focus-ring">
        <MagnifyingGlassSearch aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
        <input
          ref={field}
          value={query}
          placeholder="Search, or paste a link"
          aria-label="Search everything, yours and new"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="h-control-lg min-w-0 flex-1 basis-40 cursor-text bg-transparent text-base outline-none placeholder:text-faint-foreground"
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query) return event.stopPropagation(), onQuery("");
            if (event.key === "Enter" && query.trim()) onEnter();
          }}
        />
        {query && (
          <button type="button" aria-label="Clear" onClick={() => (onQuery(""), field.current?.focus())} className="cursor-pointer rounded-capsule text-quiet-foreground hover:text-foreground focus-visible:focus-ring svg:size-icon-md">
            <XCircleFilled />
          </button>
        )}
        <Segmented label="Show" value={show} options={SHOWS} onChange={onShow} className="py-1.5" />
      </div>
    </div>
  );
}
