import { crashWait, logCrash } from "../crashes";
import { handleFromApp } from "./appPage";
import { loopback } from "./mockupCheck";

/**
 * What the board's canvas reads of a frame's live page, another origin's: main runs one fixed, read-only script in
 * that frame alone. `at` answers the named things under a point, innermost first, for picking. `find` answers where
 * picked things are now. `watch` waits up to a second for the page to change, then answers where it changed since
 * `seq`, which flies its designer's cursor there. Both also say whether the page shows an error instead of itself,
 * and whether it drew nothing yet (`blank`), for some seconds since it loaded (`stuck`).
 * `reload` runs nothing: it waits until the page starts to load itself again or its renderer process dies (backing off
 * on repeat deaths as `crashes.ts` does). `refresh` loads a stuck page again.
 * Places are CSS pixels from the top left of the page's window.
 */
type Ask = { at: [number, number] } | { find: string[] } | { watch: { page: string; seq: number; find: string[] } } | { reset: string };
type Reload = { reload: true } | { refresh: true };
type ReloadAnswer = { reloading: true } | { crashed: true; wait: number };
type Rect = [number, number, number, number];
type Spot = { name: string; selector: string; rect: Rect };

const ANSWER_MS = 2500;
const FIND_MOST = 200;
const SCAN_MS = 100;

const SCRIPT = `(async (ask) => {
  if (location.protocol === "chrome-error:") return { gone: true };
  const me = (globalThis[Symbol.for("brigadier.board")] ??= (() => {
    const kept = { page: Math.random().toString(36).slice(2), seq: 0, changes: [], wake: () => {}, interacted: false, hadModal: false };
    const hasOpenModal = () => {
      if (document.querySelector("dialog[open]")) return true;
      for (const el of document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"], [popover]')) {
        if (el.matches?.(":popover-open")) return true;
        const b = el.getBoundingClientRect(), s = getComputedStyle(el);
        if (b.width >= 1 && b.height >= 1 && s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity) > 0) return true;
      }
      return false;
    };
    kept.hasOpenModal = hasOpenModal;
    const markUsed = () => { if (!kept.interacted) { if (hasOpenModal()) kept.hadModal = true; kept.interacted = true; } };
    window.addEventListener("pointerdown", markUsed, true);
    window.addEventListener("keydown", markUsed, true);
    const elOf = (node) => node && (node.nodeType === 1 ? node : node.parentElement);
    const note = (node) => {
      const el = elOf(node);
      if (!el || el === document.documentElement || el === document.body) return;
      kept.changes.push([++kept.seq, el]);
      if (kept.changes.length > 200) kept.changes.splice(0, 100);
      kept.wake();
    };
    // Something that changes again within 1.5s is moving, not being edited (an animated logo, a clock, a spinner):
    // it goes unheard until it has rested 5s. One batch of records is one change. The first second only learns what moves.
    const born = performance.now();
    const times = new WeakMap();
    const edited = (el, now) => {
      if (!el) return false;
      const t = times.get(el) ?? { at: -Infinity, quiet: 0, ok: false };
      if (t.at === now) return t.ok;
      if (now - t.at < 1500) t.quiet = now + 5000;
      t.at = now;
      t.ok = now >= t.quiet && now - born >= 1000;
      times.set(el, t);
      return t.ok;
    };
    new MutationObserver((records) => {
      const now = performance.now();
      for (const record of records) {
        if (!edited(elOf(record.target), now)) continue;
        if (record.type === "childList" && record.addedNodes.length) record.addedNodes.forEach(note);
        else note(record.target);
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    const canScroll = (target, dx, dy) => {
      for (let el = elOf(target); el; el = el.parentElement) {
        const root = el === document.documentElement || el === document.body;
        const style = getComputedStyle(el);
        const sy = root || /(auto|scroll)/.test(style.overflowY);
        const sx = root || /(auto|scroll)/.test(style.overflowX);
        if (sy && dy > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
        if (sy && dy < 0 && el.scrollTop > 0) return true;
        if (sx && dx > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
        if (sx && dx < 0 && el.scrollLeft > 0) return true;
      }
      return false;
    };
    window.addEventListener("wheel", (e) => {
      const zoom = e.ctrlKey || e.metaKey;
      if (!zoom && document.hasFocus() && canScroll(e.target, e.deltaX, e.deltaY)) return;
      e.preventDefault();
      window.parent?.postMessage({ brigadierBoard: "wheel", frame: window.name, dx: e.deltaX, dy: e.deltaY, mode: e.deltaMode, zoom, x: e.clientX, y: e.clientY }, "*");
    }, { passive: false });
    window.addEventListener("pointerdown", () => {
      window.parent?.postMessage({ brigadierBoard: "focus", frame: window.name }, "*");
    }, true);
    return kept;
  })());

  if (!me.interacted && me.hasOpenModal?.()) me.hadModal = true;
  if ("reset" in ask) return { lostModal: Boolean(me.hadModal && !me.hasOpenModal?.()) };

  const words = (text, most = 40) => { const t = String(text || "").replace(/\\s+/g, " ").trim(); return t.length > most ? t.slice(0, most - 1) + "…" : t; };
  const LANDMARK = { header: "Header", nav: "Navigation", footer: "Footer", main: "Main", aside: "Sidebar", form: "Form", dialog: "Dialog", section: "Section", article: "Card", table: "Table", ul: "List", ol: "List", img: "Image", svg: "Icon", input: "Text field", textarea: "Text box", select: "Dropdown", button: "Button", a: "Link" };
  // As a person would say it in plain words: its label, associated field label, words, heading, landmark, else a plain tag name.
  const nameOf = (el) => {
    const label = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title");
    if (label) return words(label);
    const tag = el.localName;
    if (/^(input|textarea|select)$/.test(tag)) {
      const lab = el.labels?.[0] && words(el.labels[0].innerText);
      if (lab) return words(lab + (tag === "select" ? " picker" : " field"));
      const ph = el.getAttribute("placeholder") || el.getAttribute("name");
      if (ph) return words(ph);
    }
    if (/^(h[1-6]|button|a|label|summary|legend|figcaption|th|option)$/.test(tag) || /^(button|tab|menuitem|option|switch|checkbox|radio)$/.test(el.getAttribute("role") || "")) {
      const t = words(el.innerText);
      if (t) return t;
    }
    if (/^(section|header|nav|form|article|aside|footer|main|dialog|fieldset)$/.test(tag)) {
      const heading = el.querySelector("h1,h2,h3,h4,h5,h6,legend");
      const t = heading && words(heading.innerText);
      if (t) return t;
    }
    if (LANDMARK[tag]) return LANDMARK[tag];
    if (el.children.length === 0 && /^(div|p|span|li|td|dd|dt|code|pre|strong|em|small)$/.test(tag)) { const t = words(el.innerText, 32); if (t) return t; }
    const ownText = el.children.length <= 2 ? words(el.innerText, 32) : "";
    if (ownText) return ownText;
    return "Section";
  };
  const selectorOf = (el) => {
    const parts = [];
    for (let at = el; at && at.nodeType === 1; at = at.parentElement) {
      if (at.id && document.querySelectorAll("#" + CSS.escape(at.id)).length === 1) { parts.unshift("#" + CSS.escape(at.id)); break; }
      if (at === document.body || at === document.documentElement || !at.parentElement) { parts.unshift(at.localName); break; }
      parts.unshift(at.localName + ":nth-child(" + ([...at.parentElement.children].indexOf(at) + 1) + ")");
    }
    return parts.join(" > ");
  };
  const rectOf = (el) => {
    const box = el?.getBoundingClientRect();
    if (!box || box.width < 1 || box.height < 1) return null;
    return [Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)];
  };
  const find = (selectors) => selectors.map((selector) => { try { return rectOf(document.querySelector(selector)); } catch { return null; } });
  const height = () => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
  // A dev server's error overlay (Vite, Next, webpack), or a server's bare error page: not a picture worth showing.
  const broken = () => {
    if (document.querySelector("vite-error-overlay, #webpack-dev-server-client-overlay")) return true;
    if (document.querySelector("nextjs-portal")?.shadowRoot?.querySelector("[data-nextjs-dialog]")) return true;
    const text = (document.body?.innerText ?? "").trim();
    return text.length < 400 && /^(cannot (get|find)|internal server error|not found|bad gateway|404|500|502|503)\\b/i.test(text);
  };
  // Nothing a person would call a picture: still parsing, or no words, media, control, widget or more than a shell of
  // a box or two. A script that threw before it drew (and so before its styles came) leaves the browser's white.
  const blank = () => {
    if (document.readyState === "loading" || !document.body) return true;
    if (document.body.innerText.trim()) return false;
    let boxes = 0, looked = 0;
    for (const el of document.body.querySelectorAll("*")) {
      if (++looked > 2000) return false;
      const box = el.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) continue;
      if (el.shadowRoot || /^(img|svg|canvas|video|picture|iframe|object|embed|input|textarea|select|button)$/.test(el.localName)) return false;
      const style = getComputedStyle(el);
      if (style.visibility === "visible" && (style.backgroundImage !== "none" || !/, 0\\)$/.test(style.backgroundColor)) && ++boxes >= 3) return false;
    }
    return true;
  };
  // Blank 3 s after its scripts ran: a dev server's hot update never reaches a page whose script threw, so only a
  // load mends it.
  const shown = () => {
    const empty = blank();
    const ran = performance.getEntriesByType("navigation")[0]?.domContentLoadedEventEnd ?? 0;
    return { blank: empty, stuck: empty && ran > 0 && performance.now() - ran > 3000 };
  };

  const SVG_NS = "http://www.w3.org/2000/svg";
  const CONTROL = "button, a, summary, label, [role='button'], [role='tab'], [role='menuitem'], [role='option'], [role='switch'], [role='checkbox'], [role='radio']";
  const SEMANTIC = /^(button|a|label|summary|input|textarea|select|h[1-6]|header|nav|footer|main|aside|section|article|form|dialog|fieldset|table|tr|li)$/;
  if (ask.at) {
    let el = document.elementFromPoint(ask.at[0], ask.at[1]);
    for (let inner; (inner = el?.shadowRoot?.elementFromPoint(ask.at[0], ask.at[1])) && inner !== el; ) el = inner;
    // Never start on an SVG shape sliver; inside a control (such as an icon button), start on the control itself.
    if (el?.namespaceURI === SVG_NS) el = el.closest("svg") ?? el;
    const control = el?.closest?.(CONTROL);
    if (control && control !== el) {
      const box = rectOf(control);
      if (el.localName === "svg" || (box && box[3] <= 64)) el = control;
    }
    const chain = [];
    for (let at = el; at && at !== document.body && at !== document.documentElement; at = at.parentElement ?? at.getRootNode().host) {
      if (at.namespaceURI === SVG_NS && at.localName !== "svg") continue;
      const rect = rectOf(at);
      if (!rect || getComputedStyle(at).display === "contents") continue;
      // Skip tiny decorative slivers (1px rules, status dots) when a real element wraps them.
      if (!chain.length && (rect[2] < 8 || rect[3] < 8) && at.parentElement && at.parentElement !== document.body) continue;
      const prev = chain.at(-1);
      if (prev && String(prev.rect) === String(rect)) {
        // Same box as what it wraps: keep the inner element unless the wrapper is a semantic or labelled one.
        if (SEMANTIC.test(at.localName) || at.getAttribute("aria-label") || at.getAttribute("role")) {
          chain[chain.length - 1] = { name: nameOf(at), selector: selectorOf(at), rect };
        }
        continue;
      }
      chain.push({ name: nameOf(at), selector: selectorOf(at), rect });
    }
    return { chain: chain.slice(0, 12), height: height() };
  }
  if (ask.find) return { rects: find(ask.find), height: height(), broken: broken(), ...shown() };

  const { page, seq } = ask.watch;
  if (page === me.page && seq >= me.seq) await new Promise((woke) => { me.wake = woke; setTimeout(woke, 1000); });
  me.wake = () => {};
  const fresh = page === me.page ? me.changes.filter(([at]) => at > seq).map(([, el]) => el) : [];
  const changed = [];
  for (const el of new Set(fresh)) {
    const rect = el.isConnected && rectOf(el);
    if (rect && changed.length < 20) changed.push({ name: nameOf(el), selector: selectorOf(el), rect });
  }
  return { page: me.page, seq: me.seq, changed, rects: find(ask.watch.find), height: height(), broken: broken(), ...shown() };
})`;

// The page may answer anything: only short words and whole numbers reach the app.
const rect = (said: unknown): Rect | null =>
  Array.isArray(said) && said.length === 4 && said.every(Number.isFinite) ? (said.map(Number) as Rect) : null;
const spots = (said: unknown): Spot[] =>
  (Array.isArray(said) ? said : []).flatMap((each) => {
    const box = rect(each?.rect);
    return box && typeof each.name === "string" && typeof each.selector === "string" && each.selector.length < 2000
      ? [{ name: each.name.slice(0, 80), selector: each.selector, rect: box }]
      : [];
  });

/**
 * The window's child frames, or `null` while the window or its main frame is gone (e.g. during a crash reload).
 * Electron lists a frame as null while its page is being swapped, whatever its types say.
 */
function liveFrames(contents: Electron.WebContents): (Electron.WebFrameMain | null)[] | null {
  if (contents.isDestroyed()) return null;
  try {
    const top = contents.mainFrame;
    if (!top || top.isDestroyed()) return null;
    return top.frames;
  } catch {
    return null;
  }
}

/** A board frame's own live page by its name, and only while it stays on this computer. */
function pageOf(contents: Electron.WebContents, name: string) {
  const frame = liveFrames(contents)?.find((each) => each && !each.isDestroyed() && each.name === name);
  return frame && (loopback(frame.url) || frame.url.startsWith("mockup:")) ? frame : null;
}

/**
 * Per-window tracker for board subframes: Electron emits neither `render-process-gone` nor `child-process-gone` when an
 * out-of-process iframe dies. Instead its `WebFrameMain` stays in `mainFrame.frames` with `isDestroyed() === true` (and
 * throws on `.name`/`.url`/`.reload()`), while removed iframes leave `mainFrame.frames` outright. Remembering each live
 * frame's name and `osProcessId` by its stable `frameTreeNodeId` lets us spot dead frames, log once per dead pid, and
 * tell the renderer to cover and reload them with `crashes.ts`'s backoff.
 */
type Tracker = {
  known: Map<number, { name: string; pid: number }>;
  reported: Set<number>;
  pending: Map<string, { ftn: number; wait: number }>;
  backs: Map<string, { reloadedAt: number; again: number }>;
  loggedPids: Set<number>;
  waiting: Map<string, (said: ReloadAnswer | null) => void>;
  inflight: Map<number, Set<() => void>>;
  timer: ReturnType<typeof setInterval> | null;
};
const trackers = new WeakMap<Electron.WebContents, Tracker>();

function trackerOf(contents: Electron.WebContents): Tracker {
  let t = trackers.get(contents);
  if (t) return t;
  t = {
    known: new Map(),
    reported: new Set(),
    pending: new Map(),
    backs: new Map(),
    loggedPids: new Set(),
    waiting: new Map(),
    inflight: new Map(),
    timer: null,
  };
  trackers.set(contents, t);
  contents.on("did-start-navigation", ({ frame, url, isSameDocument }) => {
    if (!frame || frame.isDestroyed() || isSameDocument) return;
    const { name } = frame;
    if (name.startsWith("board:")) {
      t.known.set(frame.frameTreeNodeId, { name, pid: frame.osProcessId });
      const back = t.backs.get(name);
      if (back) back.reloadedAt = Date.now();
    }
    if (frame.url !== url) return;
    t.waiting.get(name)?.({ reloading: true });
    t.waiting.delete(name);
    if (!t.waiting.size && t.timer) {
      clearInterval(t.timer);
      t.timer = null;
    }
  });
  const clear = () => {
    if (t.timer) clearInterval(t.timer);
    t.timer = null;
    for (const wake of t.waiting.values()) wake(null);
    t.waiting.clear();
    t.known.clear();
    t.reported.clear();
    t.pending.clear();
  };
  contents.on("render-process-gone", clear);
  contents.once("destroyed", clear);
  return t;
}

function scan(contents: Electron.WebContents): void {
  const t = trackers.get(contents);
  if (!t) return;
  const listed = liveFrames(contents);
  if (!listed) {
    if (contents.isDestroyed() && t.timer) {
      clearInterval(t.timer);
      t.timer = null;
    }
    return;
  }
  const frames = listed.filter((each) => each !== null);
  // A null one can't be told apart from a removed one, so nothing is forgotten until all can be read.
  if (frames.length === listed.length) {
    const present = new Set(frames.map((each) => each.frameTreeNodeId));
    for (const ftn of t.known.keys()) if (!present.has(ftn)) t.known.delete(ftn);
    for (const ftn of t.reported) if (!present.has(ftn)) t.reported.delete(ftn);
    for (const [name, entry] of t.pending) if (!present.has(entry.ftn)) t.pending.delete(name);
  }

  const newlyDead: { ftn: number; name: string; pid: number }[] = [];
  for (const frame of frames) {
    const ftn = frame.frameTreeNodeId;
    if (!frame.isDestroyed()) {
      if (frame.name.startsWith("board:")) t.known.set(ftn, { name: frame.name, pid: frame.osProcessId });
      continue;
    }
    const wakes = t.inflight.get(ftn);
    if (wakes) {
      t.inflight.delete(ftn);
      wakes.forEach((wake) => wake());
    }
    const info = t.known.get(ftn);
    if (info && !t.reported.has(ftn)) {
      t.reported.add(ftn);
      newlyDead.push({ ftn, name: info.name, pid: info.pid });
    }
  }
  if (!newlyDead.length) return;

  const byPid = new Map<number, typeof newlyDead>();
  for (const dead of newlyDead) {
    const group = byPid.get(dead.pid) ?? [];
    group.push(dead);
    byPid.set(dead.pid, group);
  }
  for (const [pid, group] of byPid) {
    let maxAgain = 0;
    let maxWait = 0;
    const plan = group.map((dead) => {
      const prev = t.backs.get(dead.name) ?? { reloadedAt: -Infinity, again: 0 };
      const { again, wait } = crashWait(prev.reloadedAt, prev.again);
      t.backs.set(dead.name, { reloadedAt: Date.now() + wait, again });
      if (wait > maxWait) {
        maxWait = wait;
        maxAgain = again;
      }
      return { ...dead, wait };
    });
    if (!t.loggedPids.has(pid)) {
      t.loggedPids.add(pid);
      setTimeout(() => t.loggedPids.delete(pid), 10_000).unref();
      logCrash(`mockup frame renderer gone: pid ${pid} (${group.length} frame${group.length === 1 ? "" : "s"})`);
      if (maxWait) logCrash(`mockup frame renderer died again ${maxAgain} time(s) soon after its reload: reloading in ${maxWait / 1000} s`);
    }
    for (const { ftn, name, wait } of plan) {
      const wake = t.waiting.get(name);
      if (wake) {
        t.waiting.delete(name);
        wake({ crashed: true, wait });
      } else {
        t.pending.set(name, { ftn, wait });
      }
    }
  }
  if (!t.waiting.size && t.timer) {
    clearInterval(t.timer);
    t.timer = null;
  }
}

function isFrameDead(contents: Electron.WebContents, name: string): boolean {
  const t = trackers.get(contents);
  const frames = t ? liveFrames(contents) : null;
  if (!t || !frames) return false;
  for (const frame of frames) {
    if (frame?.isDestroyed() && t.known.get(frame.frameTreeNodeId)?.name === name) return true;
  }
  return false;
}

async function ask(contents: Electron.WebContents, name: string, question: Ask) {
  trackerOf(contents);
  scan(contents);
  const frame = pageOf(contents, name);
  if (!frame) return isFrameDead(contents, name) ? { dead: true as const } : null;
  // A server that's gone leaves the browser's own error page (it answers so below): the canvas shows the frame's picture.
  if ("reset" in question) {
    const target = String(question.reset || "");
    if (target && URL.parse(frame.url)?.pathname !== URL.parse(target)?.pathname) return { reset: "navigate" as const };
  }
  if ("find" in question) question = { find: question.find.slice(0, FIND_MOST).map(String) };
  if ("watch" in question) question = { watch: { page: String(question.watch.page), seq: Number(question.watch.seq) || 0, find: question.watch.find.slice(0, FIND_MOST).map(String) } };
  const t = trackerOf(contents);
  const ftn = frame.frameTreeNodeId;
  let onDied: (() => void) | null = null;
  const died = new Promise<{ dead: true }>((resolve) => {
    onDied = () => resolve({ dead: true });
    const set = t.inflight.get(ftn) ?? new Set();
    set.add(onDied);
    t.inflight.set(ftn, set);
  });
  let lateTimer: ReturnType<typeof setTimeout> | undefined;
  const said = (await Promise.race([
    frame.executeJavaScript(`${SCRIPT}(${JSON.stringify(question)})`).catch(() => (frame.isDestroyed() ? { dead: true } : null)),
    died,
    new Promise((late) => (lateTimer = setTimeout(late, ANSWER_MS, null))),
  ]).finally(() => {
    clearTimeout(lateTimer);
    if (onDied) {
      const set = t.inflight.get(ftn);
      set?.delete(onDied);
      if (set && !set.size) t.inflight.delete(ftn);
    }
  })) as Record<string, unknown> | null;
  if (!said) return isFrameDead(contents, name) ? { dead: true as const } : null;
  if (said.dead === true) {
    scan(contents);
    return { dead: true as const };
  }
  if (said.gone === true) return { gone: true };
  if ("reset" in question) {
    if (said.lostModal === true && frame.reload()) return { reset: "reload" as const };
    return { reset: false as const };
  }
  const height = Number.isFinite(said.height) ? Number(said.height) : 0;
  const rects = Array.isArray(said.rects) ? said.rects.map(rect) : [];
  if ("at" in question) return { chain: spots(said.chain), height };
  const shown = { broken: said.broken === true, blank: said.blank === true, stuck: said.stuck === true };
  if ("find" in question) return { rects, height, ...shown };
  return { page: String(said.page), seq: Number(said.seq) || 0, changed: spots(said.changed), rects, height, ...shown };
}

/** Who waits for a page to load itself again or die, by its frame's name: the newest ask for a name ends the one before. */
function reloading(contents: Electron.WebContents, name: string) {
  if (!liveFrames(contents)) return Promise.resolve<ReloadAnswer | null>(null);
  const t = trackerOf(contents);
  scan(contents);
  const queued = t.pending.get(name);
  if (queued) {
    t.pending.delete(name);
    return Promise.resolve<ReloadAnswer>({ crashed: true, wait: queued.wait });
  }
  t.waiting.get(name)?.(null);
  if (!t.timer) t.timer = setInterval(() => scan(contents), SCAN_MS);
  return new Promise<ReloadAnswer | null>((told) => t.waiting.set(name, told));
}

/** A board frame's page that has the keyboard keeps its keys from the app: its Escape is told, so Play can end. */
const heard = new WeakSet<Electron.WebContents>();
function hearEscape(contents: Electron.WebContents) {
  if (heard.has(contents)) return;
  heard.add(contents);
  contents.on("before-input-event", (_event, input) => {
    const focused = contents.focusedFrame;
    if (input.type === "keyDown" && input.key === "Escape" && focused && !focused.isDestroyed() && focused.name.startsWith("board:"))
      contents.send("brigadier:board-escape");
  });
}

export function installMockupBoard(): void {
  handleFromApp("brigadier:mockup-board", (event, name: string, question: Ask | Reload) => {
    hearEscape(event.sender);
    if ("refresh" in question) return { refreshing: pageOf(event.sender, String(name))?.reload() === true };
    return "reload" in question ? reloading(event.sender, String(name)) : ask(event.sender, String(name), question);
  });
}
