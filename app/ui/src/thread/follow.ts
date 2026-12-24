/*
 * How the thread scrolls [D447, D457]. It keeps the distance from the end, not the offset. A message sent here gets
 * blank space under the end (⅔ of the view, or the view less 240px if less) and glides there; the turn grows into that
 * space, so nothing moves, until it outgrows the view: then it is followed, its work and its words alike. A turn no send
 * here began, at the end, is followed, and a row that comes there with no turn running is brought into view, its top
 * first. Scrolling up by hand stops following and gives the space up as far; back down at the end follows again.
 */

import { inner, keyWay, touches, type Way } from "./inner";
import { keepLeft, left, toPlace, type Left, type Mode, type Phase, type Space } from "./left";
import { canSnap, reduced, slide, slid, survivors, toEndEased } from "./slide";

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
  private peeking = false;
  /** Where to bring back once the rows are drawn (a session opened again). */
  private restore: Left | null = null;
  /** The row at the view's top as last seen, and its top's place in the view; `anchor`: the first that starts in the view, held there while watched. */
  private seen: { row: string; at: number; n?: number } | null = null;
  private anchor: Follow["seen"] = null;
  private opened = 0;
  private rows = survivors();

  constructor(
    readonly space: Space,
    /** `offset`: where row `id` starts in the list and its height, measured or guessed, none if it isn't held; `stands`: the row left at, or the one it folded into; `seen`: the row at `top`, or the first that starts there or under it (`whole`). */
    private readonly hooks: { older(): void; changed(): void; offset(id: string): { start: number; size: number } | undefined; stands(place: Left): string | undefined; seen(top: number, whole?: boolean): Follow["seen"] },
  ) {}

  /** Opened: at the end, or where the session was left. */
  open(key: string | undefined, running: boolean) {
    live.add(this);
    const was = key === undefined ? undefined : left.get(key);
    this.restore = was && was.distance > 0 ? was : null;
    this.opened = performance.now();
    this.stick = was ? was.stick : true;
    this.mode = running && (was?.distance ?? 0) <= AT_END ? "follow" : (was?.mode ?? "still");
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
    this.stick = true;
    if (this.phase !== "idle") this.rows.ready(this.el);
    this.setDistance(0);
    this.snap();
    if (this.phase !== "idle") this.rows.move(this.el, slides && !this.intent && performance.now() - this.opened > OPEN_MS);
  }
  private ceiling(view: number) {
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
  private snapping = () => this.el?.hasAttribute("data-end-snap") === true;

  /** This window sent a message: space under the end, then a glide to it; a new session's first, already at the top, stays [D77]. */
  place(glide = true) {
    if (!this.el) return;
    this.stopJump();
    this.hold();
    this.intent = this.restore = null;
    this.mode = "watch";
    this.decay = 0;
    this.reserve = -1;
    this.space.set(this.ceiling(this.el.clientHeight));
    if (glide) this.glide();
  }
  private glide() {
    const el = this.el;
    if (!el) return;
    this.stopPlacing();
    let [frame, start, from, moved, remainder] = [0, 0, 0, 0, 0];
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
      this.anchor = this.hooks.seen(this.top, true);
      [remainder, moved] = [distance - this.distance(), next];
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
  stopPlacing = () => {
    this.arriving = null;
    this.placing?.();
    this.placing = null;
  };
  hold() {
    this.unsnap();
    this.stick = this.peeking = false;
    [this.mode, this.anchor] = ["still", null];
    this.stopPlacing();
  }
  /** The user opens or shuts a row: it stays put; followed again once it's shut and the end is back in view. */
  peek() {
    const peeking = this.phase !== "idle" && (this.peeking || this.mode !== "still");
    this.hold();
    this.peeking = peeking;
  }
  private stopJump() {
    this.jumping?.();
    this.jumping = null;
  }

  /** The jump button: follow again; while a turn runs, or the space is still there, at once, else a short glide. */
  jump(immediate: boolean) {
    this.restore = this.intent = this.arriving = null;
    this.mode = "follow";
    if (immediate || this.space.get() > AT_END) {
      this.stopJump();
      this.unplace();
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
  private atEnd() {
    return this.placing === null && this.pending === null && this.restore === null && this.last - this.space.get() <= AT_END;
  }
  /** Row `id` came under the rest; one followed already, as a turn's last, stays followed. */
  arrive(id: string) {
    if (this.phase !== "idle" || this.mode === "follow" || this.leaving() || !this.atEnd()) return;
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
    this.reserve = this.decay = 0;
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

  setPhase(next: Phase) {
    const was = this.phase;
    if (was === next) return;
    this.phase = next;
    // Not moved since the last row came: at the end, or at the top of a row taller than the view.
    const there = this.arriving !== null || this.atEnd();
    if (next !== "idle") this.arriving = null;
    if (next === "idle") this.snap(); else this.unsnap();
    if (next === "idle") this.mode = this.mode === "follow" ? "follow" : "still";
    else if (was === "idle" && this.mode === "still" && there) {
      this.stick = this.space.get() === 0;
      this.mode = this.stick ? "follow" : "watch";
    }
    this.clearIfFits();
  }
  /** The turn is over and all its rows fit from the top: the space would only make a scrollbar, and goes without moving anything. */
  private clearIfFits() {
    const el = this.el;
    if (this.phase === "idle" && this.space.get() > 0 && this.placing === null && el?.scrollTop === 0 && this.content !== null && this.content <= el.clientHeight) this.clear();
  }

  // What the user does: which way they mean to scroll, and whether it stops following.
  intend(way: Way) {
    const el = this.el;
    if (!el) return;
    this.stopJump();
    this.arriving = null;
    const more = way === "away" ? el.scrollTop > 0 : this.distance() > 0;
    this.intent = more ? { way, at: performance.now() } : null;
    if (way === "away") more ? this.unsnap() : this.hooks.older();
  }
  /** On their way up, for a moment after their last scroll: a nudge that stayed at the end is followed again after it. */
  private leaving() {
    return this.intent?.way === "away" && this.scrolling();
  }
  private scrolling() {
    return this.intent !== null && performance.now() - this.intent.at <= INTENT_MS;
  }
  wheel = (event: WheelEvent) => {
    const el = this.el;
    if (!el || event.defaultPrevented || event.ctrlKey || event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    if (event.deltaY < 0 && inner(event, el)) return;
    this.intend(event.deltaY < 0 ? "away" : "toward");
  };
  key = (event: KeyboardEvent) => {
    const el = this.el;
    if (!el || event.defaultPrevented || event.repeat) return;
    const way = keyWay(event, el);
    if (!way || (way === "away" && inner(event, el))) return;
    this.intend(way);
  };
  /** A press on the scroller itself is its scrollbar: each scroll till it ends says which way (down only within a px of its height: not a follow's). */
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

  scroll() {
    const el = this.el;
    if (!el) return;
    const before = this.last;
    const drag = this.drag;
    if (drag) {
      const up = el.scrollTop < drag.top;
      if (up || (el.scrollTop > drag.top && Math.abs(el.scrollHeight - drag.height) <= 1)) this.intent = { way: up ? "away" : "toward", at: performance.now() };
      this.drag = { height: el.scrollHeight, top: el.scrollTop };
    }
    const now = this.distance();
    this.last = now;
    this.top = el.scrollTop;
    [this.seen, this.anchor] = [this.hooks.seen(this.top), this.hooks.seen(this.top, true)];
    const intent = this.intent;
    if (intent) this.rows.forget();
    if (!this.scrolling()) this.intent = null;
    else if (intent && (now > before ? "away" : now < before ? "toward" : null) === intent.way) {
      intent.at = performance.now();
      this.restore = null;
      if (now > before && el.scrollTop <= OLDER) this.hooks.older();
      this.byUser(now, before);
      this.stick = now <= AT_END && (this.mode !== "watch" || this.space.get() === 0);
      if (now <= AT_END && intent.way === "toward") this.intent = null;
    }
    if ((!intent || this.intent) && now < before) this.snap();
    // All of it fits and it's at the end: no space is needed.
    if (this.space.get() > 0 && el.scrollHeight <= el.clientHeight && now === 0) this.clear();
    this.collapseIfHidden();
    this.hooks.changed();
  }
  /** The user scrolled from `before` to `now`: the turn's mode (scrolling up past the end's reach leaves following), and the space given up as far as they went. */
  private byUser(now: number, before: number) {
    this.peeking = false;
    const [space, behind] = [this.space.get(), now - this.space.get()];
    if (now < before && behind <= AT_END) this.mode = now <= AT_END && space <= AT_END ? "follow" : "watch";
    else if (now > before && behind > AT_END) this.mode = "still";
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

  resized() {
    const el = this.el;
    if (!el) return;
    const [was, view] = [this.height, el.clientHeight];
    const viewChanged = view !== was;
    this.height = view;
    // Hidden (the minichat, its thread closed), or moved between the Chat tab and the minichat, the browser puts it back at its top.
    if (!this.stick && this.restore === null && (view === 0 || (viewChanged && el.scrollTop === 0 && this.top > 0 && !this.intent))) this.restore = { distance: this.last, mode: this.mode, stick: false, ...this.seen };
    if (view === 0 || (this.restore !== null && this.bringBack())) return;
    if (viewChanged) {
      // The space fits the new view; a glide under way starts again from where it is.
      const gliding = this.placing !== null;
      this.trim(this.ceiling(view));
      if (gliding) this.glide();
      // The view shrank under rows that were in it (an approval card, a taller composer): they stay in it, with the
      // footer's padding under them, so it doesn't stop short of the end and show the jump button.
      const spacer = this.spacer()?.getBoundingClientRect();
      const pad = spacer ? Math.max(0, (el.querySelector("[data-end]")?.getBoundingClientRect().top ?? spacer.bottom) - spacer.bottom) : 0;
      const end = spacer?.top;
      const top = el.getBoundingClientRect().top;
      if (!gliding && end !== undefined && end <= top + was && end + pad > top + el.clientHeight) [el.scrollTop, this.anchor] = [el.scrollTop + end + pad - top - el.clientHeight, null];
    }
    // A send empties the composer after place(). Reserve against the taller view.
    this.grew(view >= was, view > was && this.placing !== null);
    this.bring();
    // Snapped at the end, the browser keeps it there; a snap that missed is put right here.
    if (this.snapping() && this.distance() <= 1) return this.hooks.changed();
    const now = this.distance();
    // Following stays at the end through any growth or resize (stick goes only by the user's own scrolling), or a clamp.
    if (this.stick && (now > 0 || el.scrollTop < this.top) && !this.leaving()) this.toEnd(!viewChanged);
    // Moved by layout only: a scroll still on its way keeps the distance it started from.
    else if (el.scrollTop === this.top) this.last = now;
    this.hooks.changed();
  }
  /** After Virtua measured the turn: smooth its last fold only while following at the end. */
  measured() {
    this.resized();
    this.rows.measured(this.stick ? this.el : null, this.phase !== "idle");
  }
  /** Keep the top row where it was, even if rows above it folded. */
  redrawn() {
    if (!this.seen || this.restore || this.stick || this.arriving !== null || this.placing || this.scrolling() || this.last - this.space.get() <= AT_END) return;
    this.restore = { distance: this.last, mode: this.mode, stick: false, ...this.seen };
  }
  /** Still bringing back: once there, the row at the view's top is seen and the rest of `resized` runs. */
  private bringBack() {
    // Its turn ended since, folding the row away: at the top of what holds it now.
    const stands = this.hooks.stands(this.restore!);
    if (stands !== undefined && stands !== this.restore!.row) this.restore = { ...this.restore!, row: stands, at: 0 };
    const there = toPlace(this.el!, this.restore!, AT_END, this.hooks.offset);
    this.last = this.distance();
    this.top = this.el!.scrollTop;
    if (there) [this.restore, this.seen] = [null, this.hooks.seen(this.top)];
    return !there;
  }
  /** The list drew its rows for a scroll: one being brought back is put right. */
  drawn = () => void (this.restore !== null && this.resized());

  /** The rows grew: followed (no slide for a view resized), or taken from the space; the work that outgrows the view starts being followed. */
  private grew(slides: boolean, refit: boolean) {
    const el = this.el;
    const spacer = this.spacer();
    const rows = el?.firstElementChild as HTMLElement | null | undefined;
    const footer = spacer?.closest<HTMLElement>("[data-footer]");
    if (!el || !spacer || !rows || !footer) return void (this.content = null);
    const content = rows.offsetHeight + footer.offsetHeight - Number(spacer.getAttribute("height"));
    const grown = refit || this.content === null ? 0 : content - this.content;
    this.content = content;
    if (refit) this.space.set(this.ceiling(this.height));
    if (refit || this.reserve < 0) this.reserve = content + this.space.get();
    // Growth comes out of the space and shrinking gives it back up to what the send reserved (a fold, a stop, a sent
    // message's row taking its bubble's place before Virtua has measured it), so the view a send placed never moves.
    // Written now, not on the spacer's render, so a view the browser clamped as rows shrank goes back unpainted [D45].
    this.space.set(Math.max(0, Math.min(this.space.get() - grown, this.reserve - content)));
    this.clearIfFits();
    if (Number(spacer.getAttribute("height")) !== this.space.get()) spacer.setAttribute("height", String(this.space.get()));
    // Only a send's space holds the view (else Virtua's anchor does), but never against a scroll under way. Watched, by
    // its first whole row: rows over it can shrink as work under it grows, and the offset alone can't tell them apart.
    const row = this.mode === "watch" && this.anchor ? this.hooks.offset(this.anchor.row) : undefined;
    const held = row ? Math.max(0, row.start - this.anchor!.at) : grown < 0 ? Math.max(el.scrollTop, this.top) : el.scrollTop;
    if (!this.scrolling() && this.reserve > 0 && Math.abs(el.scrollTop - held) >= 1) el.scrollTop = held;
    if (this.peeking && grown < 0 && this.distance() - this.space.get() <= AT_END) [this.peeking, this.mode] = [false, "watch"];
    if (this.mode === "follow") {
      if (this.stick && !this.leaving() && this.distance() > (this.snapping() ? 1 : 0)) this.toEnd(slides);
      return;
    }
    if (this.mode !== "watch" || this.phase === "idle" || this.settling || this.space.get() > 0 || this.distance() <= 1) return;
    // Still outgrowing the view once the burst has settled, with the space used up: the turn is followed from here [D45].
    this.settling = setTimeout(() => {
      this.settling = undefined;
      if (this.mode !== "watch" || this.phase === "idle" || this.leaving() || this.space.get() > 0 || this.distance() <= 1) return;
      this.mode = "follow";
      this.clear();
      this.toEnd(true);
    }, SETTLE_MS);
  }
}
