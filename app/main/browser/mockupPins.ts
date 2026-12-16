import { handleFromApp } from "./appPage";
import { loopback } from "./mockupCheck";

/**
 * Where a note's pin is on a live mockup, as its page scrolls. The page is another origin's, so the app can't read its
 * scroll: main runs one fixed, read-only script in that frame alone. `at` answers the thing at a point as an `anchor`
 * the app hands back unread, and the point's `rest`, its place before any scrolling, as the saved picture shows it.
 * `anchors` answers each one's point now, null while it's out of sight or under something solid, once that isn't
 * `last` or a second went by.
 */
type Point = [number, number];
type Ask = { at: Point; settle?: boolean } | { anchors: string[]; last: (Point | null)[] };

/** A page that went away, or hangs, never answers. */
const ANSWER_MS = 1500;
const ANCHOR_MOST = 20_000;

const SCRIPT = `(async (ask) => {
  const root = document.scrollingElement;
  // The things themselves, while the page stays: a pin keeps to its own when the list around it changes.
  const kept = (globalThis[Symbol.for("brigadier.mockup.pins")] ??= new Map());
  const up = (element) => element.assignedSlot ?? element.parentElement ?? element.getRootNode().host ?? null;
  const scrolled = (element) => (element === root ? [0, 0] : [element.scrollLeft, element.scrollTop]);
  const within = (x, y, box) => x >= box.left && y >= box.top && x < box.right && y < box.bottom;
  const view = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const page = location.pathname + location.search;

  const pathOf = (element) => {
    const path = [];
    for (let at = element; at && at !== document; ) {
      const parent = at.parentNode;
      if (!parent) return null;
      path.unshift([at.localName, [...parent.children].indexOf(at), parent instanceof ShadowRoot]);
      at = parent instanceof ShadowRoot ? parent.host : parent;
    }
    return path;
  };
  const follow = (path) => {
    let at = document;
    for (const [tag, index, shadow] of path) {
      at = (shadow ? at.shadowRoot : at)?.children[index];
      if (at?.localName !== tag) return null;
    }
    return at;
  };

  // Where a stuck header sits before any scrolling: below what's before it, or at its parent's top.
  const unstuck = (element, style) => {
    const before = element.previousElementSibling;
    const box = before?.getBoundingClientRect();
    if (box && box.right > element.getBoundingClientRect().left) {
      return box.bottom + Math.max(parseFloat(getComputedStyle(before).marginBottom), parseFloat(style.marginTop));
    }
    const parent = up(element);
    const around = getComputedStyle(parent);
    return parent.getBoundingClientRect().top - scrolled(parent)[1] + parseFloat(around.borderTopWidth) + parseFloat(around.paddingTop) + parseFloat(style.marginTop);
  };
  const restOf = (element, x, y) => {
    for (let at = element; at; ) {
      const style = getComputedStyle(at);
      const box = at.getBoundingClientRect();
      const [left, top] = scrolled(at);
      x += left;
      y += top;
      if (at !== root && style.overflow !== "visible" && style.display !== "inline" && !within(x, y, box)) return null;
      if (style.position === "fixed") return within(x, y, view) ? [x, y] : null;
      if (style.position === "sticky" && style.top !== "auto") {
        const natural = unstuck(at, style);
        if (box.top > natural + 1) y += natural - box.top;
      }
      at = (style.position === "absolute" && at.offsetParent) || up(at);
    }
    x += root?.scrollLeft ?? 0;
    y += root?.scrollTop ?? 0;
    return within(x, y, view) ? [x, y] : null;
  };

  if (ask.at) {
    if (ask.settle) {
      // As its saved picture waits (mockupCheck.ts), though less long for a page of only boxes or shadow DOM.
      const drew = document.body?.innerText.trim() || document.querySelector("img,svg,canvas,video") || performance.now() > 5000;
      if (document.readyState !== "complete" || !drew) return null;
      await new Promise((settled) => setTimeout(settled, 400));
    }
    const x = Math.min(ask.at[0], innerWidth - 1);
    const y = Math.min(ask.at[1], innerHeight - 1);
    let element = document.elementFromPoint(x, y);
    for (let inner; (inner = element?.shadowRoot?.elementFromPoint(x, y)) && inner !== element; ) element = inner;
    const path = element && pathOf(element);
    if (!path) return null;
    const box = element.getBoundingClientRect();
    const [left, top] = scrolled(element);
    const anchor = JSON.stringify({ page, path, x: x - box.left + left, y: y - box.top + top });
    kept.set(anchor, element);
    return { anchor, rest: restOf(element, x, y) };
  }

  // Whether a thing paints a solid colour: a picture, a gradient or a see-through colour doesn't count.
  const solid = (element) => {
    const color = getComputedStyle(element).backgroundColor;
    let alpha = /^rgba|\\//.test(color) ? parseFloat(color.split(/[,/]/).at(-1)) : 1;
    for (let at = element; at && alpha; at = up(at)) alpha *= getComputedStyle(at).opacity;
    return alpha >= 0.9;
  };
  const stuck = (element, inside) => {
    for (let at = element; at && at !== inside; at = up(at)) if (/sticky|fixed/.test(getComputedStyle(at).position)) return true;
    return false;
  };
  // What's drawn over the pin's thing hides it. Its own content doesn't, unless that's stuck in place over the rest.
  const covers = (over, element) => !over.contains(element) && (!element.contains(over) || stuck(over, element)) && solid(over);

  const pointOf = (anchor) => {
    const { page: on, path, x: right, y: down } = JSON.parse(anchor);
    let element = kept.get(anchor);
    if (!element?.isConnected) {
      // Drawn again, or the page was loaded again: the same place in it, unless that's now something else.
      const again = on === page ? follow(path) : null;
      if (!again || (element && again.textContent !== element.textContent)) return null;
      kept.set(anchor, (element = again));
    }
    const box = element.getBoundingClientRect();
    const [left, top] = scrolled(element);
    const x = box.left + right - left;
    const y = box.top + down - top;
    // A page behind its own dialog may take no pointer: what holds it still says whether it shows.
    let seen = element;
    while (seen && getComputedStyle(seen).pointerEvents === "none") seen = up(seen);
    const stack = within(x, y, view) ? (seen ?? element).getRootNode().elementsFromPoint(x, y) : [];
    const depth = seen ? stack.indexOf(seen) : 0;
    const shows = within(x, y, view) && depth >= 0 && !stack.slice(0, depth).some((over) => covers(over, element));
    return shows ? [Math.round(x * 10) / 10, Math.round(y * 10) / 10] : null;
  };
  const read = () => ask.anchors.map(pointOf);
  const last = JSON.stringify(ask.last);
  return new Promise((done) => {
    let next = 0;
    const late = setTimeout(() => (cancelAnimationFrame(next), done(read())), 1000);
    const look = () => {
      const now = read();
      if (JSON.stringify(now) === last) next = requestAnimationFrame(look);
      else (clearTimeout(late), done(now));
    };
    look();
  });
})`;

// The page may answer anything: only numbers, and its own anchor within a length, reach the app.
const point = (said: unknown): Point | null =>
  Array.isArray(said) && Number.isFinite(said[0]) && Number.isFinite(said[1]) ? [Number(said[0]), Number(said[1])] : null;

async function ask(top: Electron.WebFrameMain, name: string, question: Ask) {
  const frame = top.frames.find((each) => each.name === name && (loopback(each.url) || each.url.startsWith("mockup:")));
  if (!frame) return null;
  const said: unknown = await Promise.race([
    frame.executeJavaScript(`${SCRIPT}(${JSON.stringify(question)})`).catch(() => null),
    new Promise((late) => setTimeout(late, ANSWER_MS, null)),
  ]);
  if ("anchors" in question) return Array.isArray(said) ? question.anchors.map((_, index) => point(said[index])) : null;
  const { anchor, rest } = (said ?? {}) as { anchor?: unknown; rest?: unknown };
  return typeof anchor === "string" && anchor.length <= ANCHOR_MOST ? { anchor, rest: point(rest) } : null;
}

export function installMockupPins(): void {
  handleFromApp("brigadier:mockup-pins", (event, name: string, question: Ask) => ask(event.sender.mainFrame, String(name), question));
}
