/*
 * How the thread scrolls [D447, D457]. It keeps the distance from the end, not
 * the offset. A message sent here gets blank space under the end (⅔ of the view, or the view less 240px, whichever
 * is less) and glides there; the reply grows into that space, so nothing moves. While the turn works the view
 * stays put until the work outgrows it, then follows the work; an answer started that way is followed too, one
 * started in place grows into the space and on below. A turn no send here began, at the end, is followed, and a row
 * that comes there with no turn running is brought into view, its top first. Within 24px of the end counts as there.
 * Scrolling up by hand stops following and gives the space up as far as it went; coming back down to the end follows again.
 */

import { inner, keyWay, touches, type Way } from "./inner";
import { keepLeft, left, toPlace, type Left, type Mode } from "./left";
import { reduced, slide, slid, toEndEased } from "./slide";

/** Within this of the end counts as at the end. */
const AT_END = 24;
/** Older rows load this near the top. */
export const OLDER = 64;
/** A wheel, key, scrollbar or touch counts as the user's for this long after their last scroll. */
const INTENT_MS = 1000;
/** The glide to a sent message's space: a spring with no bounce settling in this long (rate per second) [D56]. */
const PLACE_MS = 200;
const PLACE_RATE = 46.25;
/** Rust's rows come in bursts that regroup a moment later: work is followed only if it still outgrows the view then. */
const SETTLE_MS = 150;
/** Just opened (`opened`), rows measured and the snapshot replacing the kept rows put the view in place, never slide. */
const OPEN_MS = 500;

const canSnap = () => CSS.supports("container-type", "scroll-state") && CSS.supports("scroll-snap-type", "block proximity");

/** The latest turn: done, at work (thinking, tools, notes), or answering. */
export type Phase = "idle" | "work" | "answer";

/** The blank space (px) under the end, in its own store (onboarding/api's `store`) so only the spacer redraws. */
export type Space = { get(): number; set(next: number): void; use(): number };

/** The open threads, so a send that fails gives its space up (the space is cleared on a send's error). */
const live = new Set<Follow>();
export function sendFailed(cid: string) {
  for (const each of live) if (each.pending === cid) each.unplace();
}

export class Follow {
  el: HTMLElement | null = null;
  /** A message sent here and not in the rows yet. */
  pending: string | null = null;
  phase: Phase = "idle";
  private mode: Mode = "still";
  /** Following the end as content grows (the scroller's own, apart from the turn's mode). */
  private stick = true;
  private intent: { way: Way; at: number } | null = null;
  /** The distance at the last scroll seen, and the offset it was seen at. */
  private last = 0;
  private top = 0;
  /** The rows' and footer's drawn height, all but the space. */
  private content: number | null = null;
  /** What a send reserved, the content plus its space, which shrinking gives back up to (0: given up; -1: not measured). */
  private reserve = 0;
  private placing: (() => void) | null = null;
  private settling: ReturnType<typeof setTimeout> | undefined;
  private jumping: (() => void) | null = null;
  private drag: { height: number; top: number } | null = null;
  private decay = 0;
  private decaying = 0;
  private height = 0;
  /** The row that came last with no turn running, kept in view until the user or a turn moves on. */
  private arriving: string | null = null;
  /** Where to bring back once the rows are drawn (a session opened again). */
  private restore: Left | null = null;
  /** The row at the view's top as last seen, and its top's place in the view. */
  private seen: { row: string; at: number } | null = null;
  private opened = 0;

  constructor(
    readonly space: Space,
    /** `offset`: where row `id` starts in the list and its height, measured or guessed, none if it isn't held; `seen`: the row at `top`. */
    private readonly hooks: { older(): void; changed(): void; offset(id: string): { start: number; size: number } | undefined; seen(top: number): Follow["seen"] },
  ) {}

  /** Opened: at the end, or where the session was left. */
  open(key: string | undefined, running: boolean) {
    live.add(this);
    const was = key === undefined ? undefined : left.get(key);
    this.restore = was && was.distance > 0 ? was : null;
    this.opened = performance.now();
    this.stick = was ? was.stick : true;
    this.mode = running && (was?.distance ?? 0) <= AT_END ? (this.phase === "work" ? "workFollow" : "follow") : (was?.mode ?? "still");
  }
  /** Left: remember where, without the space. */
  leave(key: string | undefined) {
    live.delete(this);
    clearTimeout(this.settling);
    this.settling = undefined;
    this.stopPlacing();
    this.stopJump();
    if (this.el && key !== undefined) this.keep(key);
  }
  /** Where it is, kept for `key` (left.ts): as it scrolls too, so a page reloaded after a crash opens there; none while one is brought back. */
  keep(key: string) {
    // As last seen, not measured now: mid-commit, the view the app is going to may already have moved the layout.
    const distance = Math.max(0, this.last - this.space.get());
    // Left at the end, coming back follows it, as a first open does: a reply grown into a send's space ends there
    // without following, and nothing to bring back would open the list at its top.
    if (this.restore === null) keepLeft(key, { distance, mode: this.mode, stick: this.stick || distance <= AT_END, ...(distance > AT_END && this.seen) });
  }

  distance() {
    const el = this.el;
    return el ? Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop) : 0;
  }
  private setDistance(distance: number) {
    const el = this.el;
    if (!el) return;
    const top = Math.max(0, el.scrollHeight - el.clientHeight - distance);
    if (distance > 0) this.unsnap();
    if (el.scrollTop !== top) el.scrollTop = top;
    this.last = this.distance();
    this.top = el.scrollTop;
  }
  /** At the end, following it; `slides`, as a turn adds to the end: the rows slide from where they were drawn [D130]. */
  private toEnd(slides = false) {
    const from = this.top;
    this.stick = true;
    this.setDistance(0);
    this.snap();
    if (slides && !this.intent && this.el && this.phase !== "idle" && performance.now() - this.opened > OPEN_MS) slide(this.el.firstElementChild?.firstElementChild, this.el.scrollTop - from, this.el.clientHeight);
  }
  private ceiling() {
    const view = this.el?.clientHeight ?? 0;
    return Math.round(Math.max(0, Math.min(view * (2 / 3), view - 240)));
  }
  private spacer() {
    return this.el?.querySelector("[data-spacer]") ?? null;
  }

  /** Whether more lies below the view than the space: the jump button shows. */
  shown() {
    const el = this.el;
    if (!el || el.scrollHeight <= el.clientHeight) return false;
    const end = el.querySelector("[data-end]");
    if (!end) return this.distance() > AT_END;
    const below = end.getBoundingClientRect().bottom - (this.spacer()?.getBoundingClientRect().height ?? 0) - el.getBoundingClientRect().bottom;
    return below > AT_END;
  }

  // The end snap: while following at the very end with no space and no turn running, the browser keeps the view there.
  private snap() {
    const el = this.el;
    if (el && canSnap() && this.phase === "idle" && this.stick && this.last <= 1 && this.intent?.way !== "away" && this.space.get() === 0) el.toggleAttribute("data-end-snap", true);
  }
  private unsnap() {
    this.el?.removeAttribute("data-end-snap");
  }
  private snapping() {
    return this.el?.hasAttribute("data-end-snap") === true;
  }

  /** This window sent a message: space under the end, then a glide to it; a new session's first, already at the top, stays [D77]. */
  place(glide = true) {
    if (!this.el) return;
    this.stopJump();
    this.hold();
    this.decay = 0;
    this.reserve = -1;
    this.space.set(this.ceiling());
    if (glide) this.glide();
  }
  private glide() {
    const el = this.el;
    if (!el) return;
    this.stopPlacing();
    let frame = 0;
    let start = 0;
    let from = 0;
    let moved = 0;
    let remainder = 0;
    // Apply only this frame's movement, preserving compensation for rows measured or grown on the way.
    const step = (now: number) => {
      if (!start) {
        if (reduced()) {
          this.placing = null;
          return this.setDistance(1);
        }
        start = now;
        from = this.distance() - 1;
      }
      const t = Math.min(1, (now - start) / PLACE_MS);
      const s = (t * PLACE_MS) / 1000;
      const next = t >= 1 ? from : from * (1 - (1 + PLACE_RATE * s) * Math.exp(-PLACE_RATE * s));
      const distance = Math.max(1, this.distance() + remainder - (next - moved));
      this.setDistance(distance);
      remainder = distance - this.distance();
      moved = next;
      if (t < 1 && from > 0) frame = requestAnimationFrame(step);
      else this.placing = null;
    };
    frame = requestAnimationFrame(step);
    this.placing = () => cancelAnimationFrame(frame);
  }
  /** The send failed: no glide, no space. */
  unplace() {
    this.stopPlacing();
    this.clear();
  }
  /** A wheel, touch, press or key on the thread stops the glide where it is. */
  stopPlacing = () => {
    this.arriving = null;
    this.placing?.();
    this.placing = null;
  };
  /** Stop following: the view stays where it is. */
  hold() {
    this.unsnap();
    this.stick = false;
    this.mode = "still";
    this.stopPlacing();
  }
  private stopJump() {
    this.jumping?.();
    this.jumping = null;
  }

  /** The jump button: follow again; while a turn runs, or the space is still there, at once, else a short glide. */
  jump(running: boolean) {
    this.arriving = this.restore = null;
    this.mode = "follow";
    this.intent = null;
    if (running || this.space.get() > AT_END) {
      this.clear();
      return this.toEnd();
    }
    this.toBottom();
  }
  /** To the end, following it: an ease-out cubic over 260ms, ending once within 24px; at once if already near. */
  toBottom() {
    const el = this.el;
    if (!el) return;
    this.stick = true;
    this.unsnap();
    const from = this.distance();
    this.stopJump();
    if (reduced() || from <= AT_END) return this.toEnd();
    this.jumping = toEndEased(el, from, AT_END, () => ((this.jumping = null), this.toEnd()));
  }
  /** Away from the end, as a jump far up does: the space goes with it. */
  away() {
    this.restore = null;
    this.hold();
    this.clear();
  }
  /** The rows' end is in view, as last seen. */
  private atEnd() {
    return this.placing === null && this.pending === null && this.restore === null && this.last - this.space.get() <= AT_END;
  }
  /** Row `id` came under the rest. */
  arrive(id: string) {
    if (this.phase !== "idle" || this.intent?.way === "away" || !this.atEnd()) return;
    this.hold();
    this.arriving = id;
  }
  private bring() {
    const el = this.el;
    const row = this.arriving !== null && el?.querySelector(`[data-item="${CSS.escape(this.arriving)}"]`);
    if (!el || !row) return;
    const by = Math.min(this.distance() - this.space.get(), row.getBoundingClientRect().top - slid(el) - el.getBoundingClientRect().top);
    if (by <= 0 && (el.scrollTop <= this.top || this.intent)) return;
    if (by > 0) el.scrollTop += by;
    // A row from elsewhere (the phone, a CLI) slides into view from where it was drawn, the end snap's move too [D130].
    slide(el.firstElementChild?.firstElementChild, el.scrollTop - this.top, el.clientHeight);
    this.last = this.distance();
    this.top = el.scrollTop;
  }
  /** The space's own: gone at once, or trimmed. */
  private clear() {
    this.reserve = 0;
    this.decay = 0;
    this.space.set(0);
  }
  private trim(to: number) {
    const next = Math.max(0, Math.min(this.space.get(), Math.round(to)));
    if (next === this.space.get()) return false;
    this.space.set(next);
    this.reserve = (this.content ?? 0) + next;
    return true;
  }
  /** Space wholly under the view goes. */
  private collapseIfHidden() {
    const el = this.el;
    const spacer = this.spacer();
    if (!el || !spacer || this.space.get() <= 0 || this.placing) return;
    if (spacer.getBoundingClientRect().top >= el.getBoundingClientRect().bottom - 1) this.trim(0);
  }

  /** The latest turn changed phase. */
  setPhase(next: Phase) {
    const was = this.phase;
    if (was === next) return;
    this.phase = next;
    if (next !== "idle") this.arriving = null;
    if (next === "idle") this.snap(); else this.unsnap();
    if (this.mode === "follow") return;
    const mode = this.mode;
    if (was !== "work" && next === "work" && mode === "still") this.mode = was === "idle" && this.atEnd() && this.space.get() === 0 ? "workFollow" : "watch";
    if (this.mode === "workFollow") this.stick = true;
    if (was === "work" && next === "answer") {
      this.mode = mode === "workFollow" ? "follow" : "still";
      if (mode === "workFollow") {
        this.clear();
        this.toEnd(true);
      }
    }
    if (next === "idle") this.mode = "still";
    this.clearIfFits();
  }
  /** The turn is over and all its rows fit from the top: the space would only make a scrollbar, and goes without moving anything. */
  private clearIfFits() {
    const el = this.el;
    if (this.phase === "idle" && this.space.get() > 0 && this.placing === null && el?.scrollTop === 0 && this.content !== null && this.content <= el.clientHeight) this.clear();
  }

  // What the user does: which way they mean to scroll, and whether it stops following.
  intend(way: Way, strong = false) {
    const el = this.el;
    if (!el) return;
    this.stopJump();
    this.arriving = null;
    const more = way === "away" ? el.scrollTop > 0 : this.distance() > 0;
    if (way === "away" && more && strong && this.stick) this.hold();
    this.intent = more ? { way, at: performance.now() } : null;
    if (way === "away") {
      if (more) this.unsnap();
      else this.hooks.older();
    }
  }
  wheel = (event: WheelEvent) => {
    const el = this.el;
    if (!el || event.defaultPrevented || event.ctrlKey || event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    if (event.deltaY < 0 && inner(event, el)) return;
    this.intend(event.deltaY < 0 ? "away" : "toward", true);
  };
  key = (event: KeyboardEvent) => {
    const el = this.el;
    if (!el || event.defaultPrevented || event.repeat) return;
    const way = keyWay(event, el);
    if (!way || (way === "away" && inner(event, el))) return;
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    this.intend(way, (event.key === "PageUp" || event.key === "ArrowUp") && plain);
  };
  /** A press on the scroller itself is its scrollbar: the next scroll says which way. */
  press = (event: PointerEvent) => {
    const el = this.el;
    this.drag = null;
    this.intent = null;
    if (!el || event.pointerType !== "mouse" || event.target !== el) return;
    this.stopJump();
    this.drag = { height: el.scrollHeight, top: el.scrollTop };
    this.unsnap();
  };
  release = () => {
    if (!this.drag) return;
    this.drag = null;
    this.snap();
  };
  private touch = touches((way) => this.intend(way));
  touchStart = this.touch.start;
  touchMove = this.touch.move;
  touchEnd = this.touch.end;

  /** The scroller scrolled, by anyone. */
  scroll() {
    const el = this.el;
    if (!el) return;
    const before = this.last;
    const drag = this.drag;
    if (drag) {
      // Kept till the press ends: up is always the user's; down only with the rows' height near the same, as streamed
      // growth (a px or so) still counts as the drag, but a follow's own move to the end doesn't.
      const up = el.scrollTop < drag.top;
      if (up || (el.scrollTop > drag.top && Math.abs(el.scrollHeight - drag.height) <= 1)) this.intent = { way: up ? "away" : "toward", at: performance.now() };
      this.drag = { height: el.scrollHeight, top: el.scrollTop };
    }
    const now = this.distance();
    this.last = now;
    this.top = el.scrollTop;
    this.seen = this.hooks.seen(this.top);
    const intent = this.intent;
    if (intent && performance.now() - intent.at > INTENT_MS) this.intent = null;
    else if (intent && (now > before ? "away" : now < before ? "toward" : null) === intent.way) {
      intent.at = performance.now();
      this.restore = null;
      if (now > before && el.scrollTop <= OLDER) this.hooks.older();
      this.stick = now < before && now <= AT_END;
      this.byUser(now, before);
      if (now <= AT_END) this.intent = null;
    }
    if ((!intent || this.intent) && now < before) this.snap();
    // All of it fits and it's at the end: no space is needed.
    if (this.space.get() > 0 && el.scrollHeight <= el.clientHeight && now === 0) this.clear();
    this.collapseIfHidden();
    this.hooks.changed();
  }
  /** The user scrolled from `before` to `now`: the turn's mode, and the space given up as far as they went. */
  private byUser(now: number, before: number) {
    // Any scroll up, even within the end's 24px, leaves following; coming back down to the end follows again. Work
    // outgrowing the view takes it back only while a send's space is left to watch.
    const watch = this.phase === "work" && this.space.get() > AT_END ? "watch" : "still";
    if (now <= AT_END && now < before && this.space.get() <= AT_END) this.mode = "follow";
    else if (now > before && this.mode !== "still") this.mode = watch;
    this.stopPlacing();
    if (now === 0) return this.clear();
    if (now <= before) return;
    this.decay += now - before;
    if (this.decaying) return;
    this.decaying = requestAnimationFrame(() => {
      this.decaying = 0;
      const by = this.decay;
      this.decay = 0;
      if (this.trim(this.space.get() - by)) this.collapseIfHidden();
    });
  }

  /** Something was drawn, measured or resized: the view, the rows, the space. */
  resized() {
    const el = this.el;
    if (!el) return;
    const was = this.height;
    const viewChanged = el.clientHeight !== was;
    this.height = el.clientHeight;
    if (this.restore !== null && this.bringBack()) return;
    if (viewChanged) {
      // The space fits the new view; a glide under way starts again from where it is.
      const gliding = this.placing !== null;
      this.trim(this.ceiling());
      if (gliding) this.glide();
      // The view shrank under rows that were in it (an approval card, a taller composer): they stay in it, with the
      // footer's padding under them, so it doesn't stop short of the end and show the jump button.
      const spacer = this.spacer()?.getBoundingClientRect();
      const pad = spacer ? Math.max(0, (el.querySelector("[data-end]")?.getBoundingClientRect().top ?? spacer.bottom) - spacer.bottom) : 0;
      const end = spacer?.top;
      const top = el.getBoundingClientRect().top;
      if (!gliding && end !== undefined && end <= top + was && end + pad > top + el.clientHeight) el.scrollTop += end + pad - top - el.clientHeight;
    }
    // The view resized (the workers strip or composer above changed height): kept at the end without a slide.
    this.grew(!viewChanged);
    this.bring();
    // Snapped at the end, the browser keeps it there; a snap that missed is put right here.
    if (this.snapping() && this.distance() <= 1) return this.hooks.changed();
    const now = this.distance();
    // Following stays at the end through any growth or resize (stick goes only by the user's own scrolling), or a clamp.
    if (this.stick && (now > 0 || el.scrollTop < this.top) && this.intent?.way !== "away") this.toEnd(!viewChanged);
    // Moved by layout only: a scroll still on its way keeps the distance it started from.
    else if (el.scrollTop === this.top) this.last = now;
    this.hooks.changed();
  }
  /** Still bringing back: once there, the row at the view's top is seen and the rest of `resized` runs. */
  private bringBack() {
    const there = toPlace(this.el!, this.restore!, AT_END, this.hooks.offset);
    this.last = this.distance();
    this.top = this.el!.scrollTop;
    if (there) [this.restore, this.seen] = [null, this.hooks.seen(this.top)];
    return !there;
  }
  /** The list drew its rows for a scroll: one being brought back is put right. */
  drawn = () => void (this.restore !== null && this.resized());

  /** The rows grew: followed, or taken from the space; the work that outgrows the view starts being followed. */
  private grew(slides = true) {
    const el = this.el;
    const spacer = this.spacer();
    const rows = el?.firstElementChild as HTMLElement | null | undefined;
    const footer = spacer?.closest<HTMLElement>("[data-footer]");
    if (!el || !spacer || !rows || !footer) return void (this.content = null);
    const content = rows.offsetHeight + footer.offsetHeight - Number(spacer.getAttribute("height"));
    const grown = this.content === null ? 0 : content - this.content;
    this.content = content;
    if (this.reserve < 0) this.reserve = content + this.space.get();
    // Judged before the growth is taken from it: the growth that uses the space up is the one that overflows.
    const spaced = this.space.get() > AT_END;
    // Growth comes out of the space and shrinking gives it back up to what the send reserved (a fold, a stop, a sent
    // message's row taking its bubble's place before Virtua has measured it), so the view a send placed never moves.
    // Written now, not on the spacer's render, so a view the browser clamped as rows shrank goes back unpainted [D45].
    this.space.set(Math.max(0, Math.min(this.space.get() - grown, this.reserve - content)));
    this.clearIfFits();
    spacer.setAttribute("height", String(this.space.get()));
    // Only a send's space holds the view against shrinking; otherwise Virtua's own anchor keeps it.
    if (grown < 0 && !this.intent && this.reserve > 0 && el.scrollTop < this.top) el.scrollTop = this.top;
    // Scrolled up by hand: never pulled back to the end.
    if (this.intent?.way === "away") return;
    if (this.mode === "follow" || (this.mode === "workFollow" && this.phase === "work")) {
      // Let go (stick gone by the user's own scroll or a row opened): the view stays.
      if (!this.stick) return;
      if (this.distance() > (this.snapping() ? 1 : 0)) this.toEnd(slides);
      return;
    }
    if (this.mode !== "watch" || this.phase !== "work") return;
    // The turn's end and the room under it, against the view's bottom (the spacer's DOM height is still the old one).
    const end = el.querySelector("[data-end]");
    const room = end ? end.getBoundingClientRect().bottom - spacer.getBoundingClientRect().bottom : 0;
    const over = spaced ? spacer.getBoundingClientRect().top + room - el.getBoundingClientRect().bottom : el.scrollHeight - el.clientHeight;
    if (!spaced && this.last > AT_END) return;
    if (over <= 0 || this.settling) return;
    // Still outgrowing the view once the burst has settled, with the space used up: the work is followed from here [D45].
    this.settling = setTimeout(() => {
      this.settling = undefined;
      if (this.mode !== "watch" || this.phase !== "work" || this.intent?.way === "away" || this.space.get() > 0 || this.distance() <= 1) return;
      this.mode = "workFollow";
      this.clear();
      this.toEnd(true);
    }, SETTLE_MS);
  }
}
