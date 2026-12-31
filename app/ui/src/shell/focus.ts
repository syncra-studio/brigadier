import { useEffect } from "react";
import { browserPage, subscribePages } from "../browser/pages";
import { ask } from "../daemon";
import { onShowing } from "../mockup/bridge";
import { panelNow } from "../panel/memory";
import { settingsOpen } from "../settings/shell";
import { activeSpace } from "../sidebar/active";
import { viewsOf } from "../device/views";
import { CHAT, HOME, subscribe, tabsOf } from "./tab-store";

/**
 * What the user sees in the session in front, told to Rust (`focus_set`, crates/core/src/message/context.rs) a
 * moment after it changes; its agent hears it at the end of the user's next message, and only if it changed.
 */
const WAIT_MS = 250;
const told = new Map<string, string>();

/** The line a DOM node is on in the file viewer, if it is. */
const lineOf = (node: Node | null): number | undefined => {
  const at = (node instanceof Element ? node : node?.parentElement)?.closest("[data-line]");
  const line = Number(at?.getAttribute("data-line"));
  return Number.isFinite(line) && line > 0 ? line : undefined;
};

/** The first of `selector` in view inside `root`: what the user reads now. */
function topOf(root: Element | null, selector: string): Element | undefined {
  const top = root?.getBoundingClientRect().top ?? 0;
  return [...(root?.querySelectorAll(selector) ?? [])].find((el) => (el as HTMLElement).offsetParent && el.getBoundingClientRect().bottom > top);
}

/** In the chat in front: a split shows others beside it. */
const onScreen = (el: Element) => (el as HTMLElement).offsetParent && !el.closest("[data-rest]");
const shown = (selector: string) => [...document.querySelectorAll(selector)].find(onScreen);

function fileFocus(path: string | undefined) {
  const root = shown('[data-slot="file-tab"]');
  if (!path || !root) return path ? { path } : undefined;
  const sel = document.getSelection();
  const inside = sel && !sel.isCollapsed && root.contains(sel.anchorNode);
  const [a, b] = inside ? [lineOf(sel.anchorNode), lineOf(sel.focusNode)] : [];
  return {
    path,
    ...(a && b && { startLine: Math.min(a, b), endLine: Math.max(a, b), selectedText: sel!.toString().slice(0, 500) }),
    scrollLine: lineOf(topOf(root, "[data-line]") ?? null),
  };
}

function snapshot(owner: string): Record<string, unknown> {
  const { tabs, active } = tabsOf(owner);
  const tab = tabs.find((t) => t.id === active);
  const page = tab?.kind === "browser" ? browserPage(tab.id) : undefined;
  const review = tab?.kind === "review" ? shown('[data-slot="review-tab"]') : undefined;
  const view = {
    ...(tab?.kind === "file" && { file: fileFocus(tab.target) }),
    ...(review && { review: { scope: tab?.scope ?? "last", file: topOf(review, '[data-slot="review-file"]')?.getAttribute("data-path") ?? tab?.target, split: review.hasAttribute("data-split") } }),
  };
  if (page || view.file || view.review) lastTab.set(owner, { id: tab!.id, ...view });
  // On the Chat tab, the only one with a composer, the page, file or review they came from to ask about it, while its tab is open.
  const last = tab ? undefined : lastTab.get(owner);
  const left = last && tabs.find((t) => t.id === last.id);
  const seen = page ?? (left?.kind === "browser" ? browserPage(left.id) : undefined);
  const kinds: Record<string, number> = {};
  for (const t of tabs) kinds[t.kind] = (kinds[t.kind] ?? 0) + 1;
  const panel = panelNow(owner);
  const views = viewsOf(owner);
  // The device the user sees: the panel's in front, else one in a corner or its own window.
  const device = (panel.open && panel.device && views.active) || views.pips[0]?.device || views.windows[0]?.device;
  const mockup = tab?.kind === "mockups" || tab?.kind === "mockup" ? sideFocus() : tab ? undefined : cardFocus(owner);
  return {
    screen: settingsOpen() ? "settings" : "session",
    space: activeSpace(),
    tab: tab ? { id: tab.id, kind: tab.kind, title: page?.title ?? mockup?.title ?? "", target: tab.target ?? "" } : { id: CHAT, kind: "chat" },
    tabs: { count: tabs.length, kinds },
    ...view,
    ...(left && last?.file && { file: { ...last.file, away: true } }),
    ...(left && last?.review && { review: { ...last.review, away: true } }),
    ...(seen && { browser: { tabId: (tab ?? left)!.id, title: seen.title, url: seen.url, loading: seen.loading, failed: !!seen.failed, error: seen.error ?? undefined, tabs: kinds.browser ?? 0, ...(left && { away: true }) } }),
    ...(mockup && { mockup }),
    ...(tab?.kind === "terminal" && { terminal: { open: true, id: tab.id } }),
    ...(device && { device }),
    panel: { open: panel.open, card: panel.open ? (panel.device ? "device" : panel.files ? "files" : undefined) : undefined },
  };
}

/** By session, the page, file or review tab in front last, a file's or review's as it was seen. */
const lastTab = new Map<string, { id: string; file?: object; review?: object }>();

/** By session, the design its chat showed last: sending "build this" scrolls the card away. */
const lastSeen = new Map<string, ReturnType<typeof designOf>>();

/** The design in the chat the user sees most of, else the one they saw last. */
function cardFocus(owner: string) {
  const seen = (el: Element) => {
    const { top, bottom } = el.getBoundingClientRect();
    return onScreen(el) ? Math.min(bottom, innerHeight) - Math.max(top, 0) : 0;
  };
  const [card] = [...document.querySelectorAll('[data-slot="design-card"]')].filter((el) => seen(el) > 0).sort((a, b) => seen(b) - seen(a));
  if (card) lastSeen.set(owner, designOf(card));
  const last = lastSeen.get(owner);
  return card || !last ? last : { ...last, away: true };
}

/** The design selected in the Mockups tab in front. */
const sideFocus = () => designOf([...document.querySelectorAll('[role="tabpanel"] [data-slot="design-side"]')].find((each) => !each.closest("[inert], [data-rest]")));

function designOf(el: Element | null | undefined) {
  if (!(el instanceof HTMLElement)) return undefined;
  const { feature, title = "", frame = "", name = "" } = el.dataset;
  return { feature: Number(feature), title, frame, name };
}

/** Publishes `owner`'s focus while its tab bar shows: Home and a draft have no agent to tell. */
export function useFocus(owner: string): void {
  useEffect(() => {
    if (!owner || owner === HOME || owner.startsWith("@")) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = () => {
      const focus = JSON.stringify(snapshot(owner));
      if (told.get(owner) === focus) return;
      ask({ op: "focus_set", session: owner, focus: JSON.parse(focus) }, (reply) => reply.ok && told.set(owner, focus));
    };
    // From the first change, never put off by the next: typing and a chat that scrolls fire all the time.
    const soon = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        publish();
      }, WAIT_MS);
    };
    // Back at the Mac: the phone may have told its own view since (mobile/src/mac/focus.ts), so tell this one again.
    const back = (e: Event) => e.target === window && (told.delete(owner), soon());
    addEventListener("focus", back);
    const shows = () => document.visibilityState === "visible" && (told.delete(owner), soon());
    document.addEventListener("visibilitychange", shows);
    const offTabs = subscribe(soon), offPages = subscribePages(soon), offDesigns = onShowing(soon);
    const events = ["scroll", "hashchange", "focus", "click"] as const;
    for (const e of events) addEventListener(e, soon, true);
    document.addEventListener("selectionchange", soon);
    // What has no event of its own here (the panel, Settings) is looked at now and then, never while the window is
    // hidden (not unfocused: a <webview> the user clicks into takes focus from this document), so an idle Mac in the
    // background never tells over the phone's view. A change made here is told whenever.
    const every = setInterval(() => document.visibilityState !== "hidden" && soon(), 3000);
    soon();
    return () => {
      clearTimeout(timer);
      clearInterval(every);
      offTabs();
      offPages();
      offDesigns();
      for (const e of events) removeEventListener(e, soon, true);
      removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", shows);
      document.removeEventListener("selectionchange", soon);
    };
  }, [owner]);
}
