/*
 * The sidebar's feel, to tune in one place [lead's Arc numbers, Arc 1.177's own]. What CSS draws (hover, Clear, the
 * foot's icons) is theme.css's --duration-sidebar-* times and --ease-sidebar-quick, made by `spring` from `quick`; the
 * widths are its --spacing-left-sidebar-* lengths.
 */

export type Spring = readonly [response: number, fraction: number];

/** Springs as response (s) and damping fraction: stiffness (2π/response)², damping 4π·fraction/response, mass 1. */
export const SPRINGS = {
  /** A foot button or space, hovered or picked; Clear's count. */
  quick: [0.18, 0.8],
  /** A swipe's list settling on its space, or back. */
  swipe: [0.25, 1],
  /** A click or a key changing the space. */
  space: [0.4, 1],
  /** The sidebar shown or hidden: the toggle, ⌘B, a drag past its fold. */
  fold: [0.25, 0.9],
  /** A tile pressed (Arc's favourites'). */
  tile: [0.2, 0.5],
  /** A tile's count coming in (Arc's favourites'). */
  count: [0.4, 0.6],
  /** A row's Pin or Archive pressed (Arc's close button). */
  action: [0.3, 0.6],
  /** A folder's drawer pulled open: a touch of give as it lands. */
  drawer: [0.34, 0.86],
  /** A folder's drawer tucked shut. */
  tuck: [0.28, 0.94],
  /** What's held turning from a row to a tile over the favorites, and back. */
  morph: [0.14, 0.99],
} as const satisfies Record<string, Spring>;

/**
 * Two fingers across the sidebar change its space: the list follows them at Arc's 0.5 scroll scale, committing
 * on release velocity >= `vel` (scaled pt/frame) or past half. Past the last space a white + ring fills
 * to a solid disc at `armPt` (23.5 pt damped pull) and opens New space on release.
 * Past the first the list only gives a little. Driven directly by macOS NSEvent phases (sideways.ts).
 */
export const SWIPE = { scale: 0.5, vel: 5, armPt: 23.5, disarmPt: 20.5, stretch: 0.15, reach: 255 };

/** How far a pull of `dist` past an end shows: (1 − 1/(dist·0.15/255 + 1))·255. */
export const rubber = (dist: number) => (1 - 1 / ((dist * SWIPE.stretch) / SWIPE.reach + 1)) * SWIPE.reach;

const still = matchMedia("(prefers-reduced-motion: reduce)");
const springCache = new Map<string, { easing: string; duration: number }>();

/** A spring as a CSS easing and how long it takes to settle (ms), for an element's `animate`; none with reduced motion. */
export function spring([response, fraction]: Spring): { easing: string; duration: number } {
  const key = `${response}:${fraction}`;
  let built = springCache.get(key);
  if (!built) {
    const w0 = (2 * Math.PI) / response;
    const wd = w0 * Math.sqrt(Math.max(1 - fraction * fraction, 1e-6));
    const at = (t: number) => 1 - Math.exp(-fraction * w0 * t) * (Math.cos(wd * t) + ((fraction * w0) / wd) * Math.sin(wd * t));
    let end = 5;
    while (end > 0 && Math.abs(1 - at(end)) <= 0.001) end -= 0.001;
    const points = Array.from({ length: 25 }, (_, i) => (i === 24 ? 1 : +at((end * i) / 24).toFixed(3)));
    built = { easing: `linear(${points.join(", ")})`, duration: Math.round(end * 1000) };
    springCache.set(key, built);
  }
  return { easing: built.easing, duration: still.matches ? 0 : built.duration };
}

/** Pressed, `el` gives to 95% (a tile to 99%) and springs back as it's let go, with `how`. */
export function press(el: HTMLElement, how: Spring) {
  const motion = spring(how);
  const held = el.animate([{ scale: 1 }, { scale: how === SPRINGS.tile ? 0.99 : 0.95 }], { ...motion, fill: "forwards" });
  const up = () => {
    removeEventListener("pointerup", up);
    removeEventListener("pointercancel", up);
    const from = getComputedStyle(el).scale;
    held.cancel();
    el.animate([{ scale: from }, { scale: 1 }], motion);
  };
  addEventListener("pointerup", up);
  addEventListener("pointercancel", up);
}

/** A timed curve for an element's `animate`; none with reduced motion. */
const curve = (duration: number, easing: string) => ({ easing, duration: still.matches ? 0 : duration });
/** A folder opening or closing as a spring drawer, or closing on the open chat (Arc's, from the owner's recording). */
export const FOLDER = {
  open: () => spring(SPRINGS.drawer),
  close: () => spring(SPRINGS.tuck),
  closeOnOpenChat: () => curve(108, "cubic-bezier(0.27, 0.31, 0.31, 0.95)"),
};
/** A row moving to its place, coming in or going (Arc's, from the owner's recording). */
export const rowMove = () => curve(120, "cubic-bezier(0, 0, 0.58, 1)");
/** A folder made or deleted: the rows below open or close its gap as it fades in or out (Arc's live folder). */
const gap = () => curve(150, "cubic-bezier(0, 0, 0.58, 1)");

/** How far a folder's rows slide out from under it, and a row coming into one. */
const SLIDE = 8;
/** A folder's rows out from under it one after another, `STEP` ms apart, the first `MOST` of them; the rest with the last. */
const STEP = 20;
const MOST = 8;
const TUCKED = { translate: `0px ${-SLIDE}px`, opacity: "0", scale: "0.96" };
const OUT = { translate: "0px 0px", opacity: "1", scale: "1" };
/** The folders folding now, or fitting what came or went (`fit`), by their box (live.tsx's Drawer): its height's animation first, then its list's or its rows'. */
const folding = new Map<HTMLElement, { to: "open" | "shut" | "fit"; moves: Animation[] }>();
/** How far each fold since the last `glide` takes what's below it; the fold itself moves that. */
const shifts = new Map<HTMLElement, number>();

/** A fold is over, or its box gone: the box is its own height again. */
export function settle(box: HTMLElement) {
  for (const each of folding.get(box)?.moves ?? []) each?.cancel();
  folding.delete(box);
}

/**
 * Folds `box` open or shut from how it looks now, what's below moving with its height. A chat that shows while it's shut
 * too (`rest`) slides to the top as the others go under. `shut` once it's closed: its list goes then, and `settle`.
 */
export function fold(box: HTMLElement, open: boolean, rest: string | null, shut: () => void) {
  const list = box.firstElementChild as HTMLElement;
  const row = rest && list.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(rest)}"]`);
  const motion = open ? FOLDER.open() : row ? FOLDER.closeOnOpenChat() : FOLDER.close();
  const full = list.offsetHeight;
  // With the room round its list.
  const small = row ? row.offsetHeight + full - (list.firstElementChild as HTMLElement).offsetHeight : 0;
  // Its rows cascade out from under it and tuck back, but not round the chat that stays.
  const rows = row ? [] : [...list.querySelectorAll<HTMLElement>(":scope > ul > li")];
  const under = { translate: `0px ${row ? list.getBoundingClientRect().top + 1 - row.getBoundingClientRect().top : -SLIDE}px`, opacity: row ? "1" : "0" };
  const out = { translate: "0px 0px", opacity: "1" };
  const look = getComputedStyle(list);
  const turning = folding.has(box);
  const was = turning ? { height: box.getBoundingClientRect().height, translate: look.translate, opacity: look.opacity } : open ? { height: small, ...under } : { height: full, ...out };
  // Turned mid-way, each row goes on from where it is.
  const at = rows.map((each) => (turning ? (({ translate, opacity, scale }) => ({ translate, opacity, scale }))(getComputedStyle(each)) : open ? TUCKED : OUT));
  settle(box);
  shifts.set(box, (shifts.get(box) ?? 0) + (open ? full - small : small - full));
  if (!motion.duration) return open ? undefined : shut();
  const how = { ...motion, fill: open ? "none" : "forwards" } as const;
  const { height, ...from } = was;
  const grow = box.animate([{ height: `${height}px`, overflow: "clip" }, { height: `${open ? full : small}px`, overflow: "clip" }], how);
  const lead = Math.min(rows.length, MOST) - 1;
  // Out top first, back bottom first; each lands as the drawer does, so its end never cuts one short.
  const cascade = rows.map((each, i) => {
    const delay = turning ? 0 : Math.max(0, open ? Math.min(i, lead) : lead - i) * STEP;
    return each.animate([at[i]!, open ? OUT : TUCKED], { easing: motion.easing, delay, duration: Math.max(motion.duration - delay, 1), fill: open ? "backwards" : "forwards" });
  });
  // Its list moves as one where its rows don't, or turned mid-way, back from where it was.
  const whole = !rows.length || turning ? [list.animate([from, open || rows.length ? out : under], how)] : [];
  folding.set(box, { to: open ? "open" : "shut", moves: [grow, ...cascade, ...whole] });
  grow.onfinish = () => (open ? settle(box) : shut());
}

/** Each open folder's rows, by their chat, and where they sit in its box, so one that goes fades where it was. */
const placed = new WeakMap<HTMLElement, [HTMLElement, string | undefined, DOMRect][]>();

/** Notes where `box`'s rows sit now, for `fit`. */
export function place(box: HTMLElement) {
  const at = box.getBoundingClientRect();
  const rows = [...box.querySelectorAll<HTMLElement>(":scope > * > ul > li")];
  placed.set(box, rows.map((row) => [row, row.dataset.rowId ?? row.querySelector<HTMLElement>("[data-row-id]")?.dataset.rowId, ((r) => new DOMRect(r.x - at.x, r.y - at.y, r.width, r.height))(row.getBoundingClientRect())]));
}

/** An open folder's rows came or went: `box` eases from `was` tall to its height now, what's below moving with it. */
export function fit(box: HTMLElement, was: number) {
  const full = (box.firstElementChild as HTMLElement).offsetHeight;
  const motion = rowMove();
  const at = box.getBoundingClientRect();
  // Only rows you can see fade: not in another space's slide or a hidden column, nor scrolled out of its list.
  const view = !box.closest("[inert]") && box.closest("[data-space-list]")?.getBoundingClientRect();
  // Only a chat that left: one drawn again in a new row stays as it is.
  const left = (row: HTMLElement, id?: string) => !row.isConnected && !(id && box.querySelector(`[data-row-id="${CSS.escape(id)}"]`));
  for (const [row, id, where] of placed.get(box) ?? [])
    if (left(row, id) && view && at.y + where.bottom > view.top && at.y + where.top < view.bottom) float(row, new DOMRect(at.x + where.x, at.y + where.y, where.width, where.height), [{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.97 }], spring(SPRINGS.tuck));
  if (full === was || !motion.duration) return;
  const from = folding.has(box) ? box.getBoundingClientRect().height : was;
  settle(box);
  shifts.set(box, (shifts.get(box) ?? 0) + full - was);
  const grow = box.animate([{ height: `${from}px`, overflow: "clip" }, { height: `${full}px`, overflow: "clip" }], motion);
  folding.set(box, { to: "fit", moves: [grow] });
  grow.onfinish = () => settle(box);
}

/** A folder's row as last drawn: what fades if it goes (a live folder with its rows), where, and the box it was in. */
type Head = { el: HTMLElement; at: DOMRect; scroll: number; box: Element | null };
/** The list showing, where each of its rows was, folds done, and its folders' rows. */
let seen: { id: string; list: HTMLElement; busy: boolean; tops: Map<string, number>; heads: Map<string, Head> } | null = null;
/** The list to glide before the next paint. */
let due: { list: HTMLElement; id: string } | null = null;
let glideFrame = 0;
/** Every folder ever drawn here: only one never seen before is new, not one a space change or a filter shows again; a folder that shows by itself is new when it says so (`data-new`). */
const known = new Set<string>();

/** Rows of space `id`'s `list` moving to their place or coming in, less what a fold moves; not as the space changes. */
function glide(list: HTMLElement, id: string) {
  if (glideFrame) {
    cancelAnimationFrame(glideFrame);
    glideFrame = 0;
  }
  // Switching spaces plays no row-move animation; capture the baseline after paint so the switch skips forced layout.
  if (seen?.id !== id) {
    shifts.clear();
    seen = { id, list, busy: true, tops: new Map(), heads: new Map() };
    glideFrame = requestAnimationFrame(() => {
      glideFrame = 0;
      if (list.isConnected && seen?.id === id && seen.list === list) glide(list, id);
    });
    return;
  }
  // Not as it loads: a list empty once loaded is a list.
  const was = !seen.busy ? seen.tops : null;
  const tops = new Map<string, number>();
  const heads = new Map<string, Head>();
  const made: HTMLElement[] = [];
  let motion = rowMove();
  const topOf = (el: HTMLElement) => {
    let top = 0;
    for (let node: HTMLElement | null = el; node && node !== list; node = node.offsetParent as HTMLElement | null) top += node.offsetTop;
    return top;
  };
  // Measured as the folds end, so one halfway is never taken for a move.
  const grows = [...folding.values()].map((each) => ({ grow: each.moves[0], at: each.moves[0].currentTime }));
  for (const { grow } of grows) grow.currentTime = Number(grow.effect!.getComputedTiming().endTime) - 0.01;
  const moves: [HTMLElement, Keyframe[]][] = [];
  // Only a row seen on its way moves: in a long list the rest are never drawn.
  const start = list.scrollTop;
  const end = start + list.clientHeight;
  const shows = (row: HTMLElement, from: number, to: number) => Math.min(from, to) < end && Math.max(from, to) + row.offsetHeight > start;
  /** How far each live folder's card moves, its rows with it; null for one coming in. */
  const cards = new Map<HTMLElement, number | null>();
  // Each row, each folder's and group's own row, and each part's header.
  for (const row of list.querySelectorAll<HTMLElement>("[data-row-id], [data-flip]")) {
    const key = row.dataset.rowId ?? row.dataset.flip!;
    const inside = [...folding].find(([box]) => box.contains(row));
    // Under a closing folder: where it'll show if it stays, the folder's first.
    const top = inside?.[1].to === "shut" ? topOf(inside[0]) + 1 : topOf(row);
    tops.set(key, top);
    const auto = key.startsWith("auto:");
    const part = key.startsWith("s:");
    const head = auto || part || key.startsWith("f:");
    const card = row.closest<HTMLElement>(".live-card");
    // A live folder moves as its whole card.
    const el = head && card ? card : row;
    if (head) {
      heads.set(key, { el, at: el.getBoundingClientRect(), scroll: list.scrollTop, box: el.parentElement!.closest("[data-drawer]") });
      if (was && !part && (auto ? row.hasAttribute("data-new") : !known.has(key))) made.push(row);
      row.removeAttribute("data-new");
      known.add(key);
    }
    if (!was || (inside && inside[1].to !== "fit")) continue;
    let before = was.get(key);
    const ride = !head && card ? cards.get(card) : 0;
    if (ride === null) continue;
    if (before === undefined) {
      if (head && card) cards.set(card, null);
      if ((head && card) || shows(row, top, top)) moves.push([el, [{ opacity: 0, translate: `0px ${row.closest("[data-drawer]") ? -SLIDE : 0}px` }, { opacity: 1, translate: "0px 0px" }]]);
      continue;
    }
    // The other spaces' lists, off to the side, fold too.
    for (const [box, by] of shifts) if (list.contains(box) && box.compareDocumentPosition(row) === Node.DOCUMENT_POSITION_FOLLOWING) before += by;
    const by = before - top - (ride ?? 0);
    if (head && card) cards.set(card, by);
    if (by && ((head && card) || shows(row, before, top))) moves.push([el, [{ translate: `0 ${by}px` }, { translate: "0" }]]);
  }
  for (const { grow, at } of grows) grow.currentTime = at;
  // A folder deleted fades where it was; not one under a folder that shut, nor scrolled out of the list, nor in a list
  // hidden under Space settings or New space: what fades is drawn over everything.
  const view = list.getBoundingClientRect();
  const hidden = list.closest("[inert]") !== null;
  const gone = was && !hidden ? [...seen!.heads].filter(([key, { box }]) => !tops.has(key) && (!box || (box.isConnected && !box.hasAttribute("data-shut")))) : [];
  if (made.length || gone.length) motion = gap();
  // One that shows by itself goes as it came, backwards: its name first, then it fades, a header left empty with it, as its gap closes.
  const leaves = gone.some(([key]) => key.startsWith("auto:"));
  const wipe = sweep();
  const delay = leaves ? wipe.duration * 0.6 : 0;
  for (const [key, { el, at, scroll }] of gone) {
    const where = new DOMRect(at.x, at.y + scroll - list.scrollTop, at.width, at.height);
    if (where.bottom <= view.top || where.top >= view.bottom) continue;
    const over = float(el, where, leaves ? [{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }] : [{ opacity: 1 }, { opacity: 0 }], leaves ? { ...wipe, easing: "linear" } : motion);
    if (over && key.startsWith("auto:")) sparkle(over, true);
  }
  for (const [row, frames] of moves) row.animate(frames, { ...motion, delay, fill: "backwards" });
  if (!hidden) for (const row of made) sparkle(row);
  shifts.clear();
  seen = { id, list, busy: Boolean(list.querySelector("[aria-busy]")), tops, heads };
}

/** Measures text as `el` draws it. */
const ruler = document.createElement("canvas").getContext("2d")!;

/** A new folder's name coming in, or one's that shows by itself going. */
const sweep = () => curve(280, "cubic-bezier(0.3, 0, 0.4, 1)");

/** A folder just made (Arc's live folder): its name shows left to right as a burst of sparkles trails off its end; `going`, it's wiped right to left as they drift off. */
function sparkle(head: HTMLElement, going = false) {
  const text = head.querySelector<HTMLElement>("input, .truncate");
  const motion = sweep();
  if (!text || !motion.duration) return;
  const look = getComputedStyle(text);
  ruler.font = look.font;
  const box = text.getBoundingClientRect();
  const start = box.left + parseFloat(look.paddingLeft);
  const w = Math.min(ruler.measureText(text instanceof HTMLInputElement ? text.value : (text.textContent ?? "")).width, box.right - start);
  // A soft edge 8px wide crosses the name, left to right.
  const pad = start - box.left;
  const mask = { maskImage: "linear-gradient(to right, var(--color-foreground) calc(100% - 8px), transparent)", maskRepeat: "no-repeat" };
  text.animate([{ ...mask, maskSize: `${pad}px 100%` }, { ...mask, maskSize: `${pad + w + 8}px 100%` }], { ...motion, direction: going ? "reverse" : "normal", fill: going ? "forwards" : "none" });
  const over = layer();
  if (!over) return;
  over.classList.replace("inset-auto", "inset-0");
  // Each from the edge as it passes, the last few from the end, flying past the name's end and off to the right.
  const dots = Array.from({ length: 18 }, (_, i) => {
    const when = Math.min(i / 12, 1);
    const along = going ? 1 - when : when;
    const dot = document.createElement("span");
    const size = 1.5 + Math.random() * 1.5;
    dot.className = "absolute rounded-full bg-foreground";
    const place = { width: `${size}px`, height: `${size}px`, left: `${start + w * along}px`, top: `${box.top + box.height / 2 + (Math.random() - 0.5) * box.height * 0.6}px` };
    over.append(dot);
    const dx = (going ? 0 : w * (1 - along)) + 6 + Math.random() * 36;
    const dy = (Math.random() - 0.5) * 14;
    return dot.animate([{ opacity: 0, translate: "0 0" }, { opacity: 1, offset: 0.15 }, { opacity: 0, translate: `${dx}px ${dy}px`, scale: 0.4 }].map((each) => ({ ...place, ...each })), { duration: 220 + Math.random() * 60, delay: motion.duration * when * 0.8 + (i > 12 ? Math.random() * 40 : 0), easing: "cubic-bezier(0.1, 0.7, 0.3, 1)", fill: "backwards" });
  });
  void Promise.all(dots.map((each) => each.finished)).finally(() => over.remove());
}

/** Glides `next`, else the list showing, before the next paint, once: after what this draw brings with it too, as a live folder does the Pinned header. */
export function glideSoon(next?: { list: HTMLElement; id: string }) {
  if (!due) queueMicrotask(() => {
    const now = due;
    due = null;
    if (now?.list.isConnected) glide(now.list, now.id);
  });
  due = next ?? due ?? seen;
}

/** A count that changed, or came in, drops into place. */
export const countIn = (el: HTMLElement) => void el.animate([{ opacity: 0, translate: `0px ${-SLIDE / 2}px` }, { opacity: 1, translate: "0px 0px" }], spring(SPRINGS.quick));

/** A tile moving to its slot and size, making room, coming in or going (from the owner's recording). */
export const tileMove = () => curve(133, "cubic-bezier(0, 0, 0.58, 1)");

/** A copy of `el` over everything at `at` while it moves as `frames`, so no list's edge cuts it. */
function float(el: HTMLElement, at: DOMRect, frames: Keyframe[], motion: { easing: string; duration: number }): HTMLElement | undefined {
  const over = motion.duration ? layer() : undefined;
  if (!over) return;
  over.append(el.cloneNode(true));
  const place = { left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px` };
  const move = over.animate(frames.map((each) => ({ ...place, ...each })), motion);
  // Cut short too, it goes: none stays over the sidebar.
  move.onfinish = move.oncancel = () => over.remove();
  return over;
}

/** A layer over everything in the sidebar's column, for what moves past a list's edge; the caller removes it. */
export function layer(): HTMLElement | undefined {
  const column = document.querySelector(".sidebar-column");
  if (!column) return;
  const over = document.createElement("div");
  over.popover = "manual";
  over.inert = true;
  over.className = "pointer-events-none fixed inset-auto m-0 list-none overflow-visible border-0 bg-transparent p-0 text-inherit";
  column.append(over);
  over.showPopover();
  return over;
}

/** What's gone from the page fades where it was. */
export const fadeAway = (el: HTMLElement, at: DOMRect, motion: { easing: string; duration: number }) => void float(el, at, [{ opacity: 1 }, { opacity: 0 }], motion);

/** What the drag holds, where the pointer took hold of it, and its fill then, which its picture keeps; `shaped` while held.tsx draws it as what it lands as. */
export const grab: { el?: HTMLElement; x: number; y: number; fill: string; shaped?: boolean } = { x: 0, y: 0, fill: "" };

/**
 * Let go at x, y, what was dragged flies from there to its new place (`find`'s, once laid out), which stays empty till it
 * lands; its old row fades if it left its list. `centred`: the pointer had no hold on it, as a row dropped as a tile.
 */
export function land(find: () => HTMLElement | null | undefined, { clientX, clientY }: { clientX: number; clientY: number }, centred = false): void {
  const { el: old, x, y, fill } = grab;
  const was = old?.getBoundingClientRect();
  requestAnimationFrame(() => {
    if (old && was && !old.isConnected) fadeAway(old, was, rowMove());
    const el = find();
    if (!el) return;
    // Its list's own slide to the new place gives way to this.
    for (const each of el.getAnimations({ subtree: true })) if (!(each instanceof CSSAnimation || each instanceof CSSTransition)) each.cancel();
    const to = el.getBoundingClientRect();
    const from = { x: clientX - (centred ? to.width / 2 : x), y: clientY - (centred ? to.height / 2 : y) };
    // As quick as a tile's move, from the owner's recording.
    const motion = curve(133, "cubic-bezier(0, 0, 0.58, 1)");
    const over = float(el, to, [{ translate: `${from.x - to.x}px ${from.y - to.y}px` }, { translate: "0px 0px" }], motion);
    if (!over) return;
    over.querySelector("[data-nav-row]")?.animate([{ backgroundColor: fill }, { backgroundColor: fill }], motion);
    el.animate([{ opacity: 0 }, { opacity: 0 }], motion);
  });
}
