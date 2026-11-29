// A mockup variant's agent drawing live [D2066]: one MutationObserver in its page, read by a long poll only while it
// draws, puts the agent's cursor in the app where the page last changed (browser/overlay.ts's drewAt). Nothing runs
// per frame; between changes only the poll's answer is awaited.
import { useEffect, useRef } from "react";

import { agentPage, type BrowserBounds, pageBounds } from "../browser/layer";
import { drewAt } from "../browser/overlay";
import { pageReady } from "../browser/pages";

// One observer per document. Each call answers with the box of the last element a batch changed, a batch being what
// changes in 150ms from its first change; a call answers the one before it with nothing. The page's head is skipped:
// a style swapped in there has no box.
const NEXT = `new Promise((resolve) => {
  const s = (window.__brigadierDrew ??= {});
  s.resolve?.(null);
  s.resolve = resolve;
  if (s.observer) return;
  s.observer = new MutationObserver((records) => {
    for (const r of records) {
      const added = r.type === "childList" && r.addedNodes[0] instanceof Element ? r.addedNodes[0] : null;
      const n = added ?? (r.target instanceof Element ? r.target : r.target.parentElement);
      if (n && !n.closest("head")) s.last = n;
    }
    if (s.timer) return;
    s.timer = setTimeout(() => {
      s.timer = 0;
      const b = s.last?.isConnected ? s.last.getBoundingClientRect() : null;
      s.last = null;
      if (!b || !(b.width || b.height) || !s.resolve) return;
      const answer = s.resolve;
      s.resolve = null;
      answer({ x: b.x, y: b.y, width: b.width, height: b.height });
    }, 150);
  });
  s.observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "src"] });
})`;

const wait = (ms: number) => new Promise<null>((resolve) => setTimeout(() => resolve(null), ms));

/** The next change's box in tab `tab`'s page, in the app's px; null after 5s, for a page that reloaded meanwhile. */
async function next(tab: string): Promise<BrowserBounds | null> {
  try {
    const { element, zoom } = agentPage(tab);
    if (!element) return wait(1000);
    const box = (await Promise.race([element.executeJavaScript(NEXT), wait(5000)])) as BrowserBounds | null;
    return box && { x: box.x * zoom, y: box.y * zoom, width: box.width * zoom, height: box.height * zoom };
  } catch {
    // No page yet, or not ready.
    return wait(1000);
  }
}

/** While `drawing`, the agent's cursor follows what changes in tab `tab`'s page, named by `label`. */
export function useDrawingCursor(tab: string, label: string, drawing: boolean): void {
  const words = useRef(label);
  words.current = label;
  useEffect(() => {
    if (!drawing) return;
    let on = true;
    void (async () => {
      while (on) {
        const box = await next(tab);
        const bounds = pageReady(tab) ? pageBounds(tab) : null;
        // Behind its tab the page shows nothing: no cursor.
        if (on && box && bounds) drewAt(tab, words.current, box, bounds);
      }
    })();
    return () => {
      on = false;
    };
  }, [tab, drawing]);
}
