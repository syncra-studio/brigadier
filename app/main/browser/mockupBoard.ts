import { handleFromApp } from "./appPage";
import { loopback } from "./mockupCheck";

/**
 * What the board's canvas reads of a frame's live page, another origin's: main runs one fixed, read-only script in
 * that frame alone. `at` answers the named things under a point, outermost first, for picking. `find` answers where
 * picked things are now. `watch` waits up to a second for the page to change, then answers where it changed since
 * `seq`, which flies its designer's cursor there. Both also say whether the page shows an error instead of itself,
 * and whether it drew nothing yet (`blank`), for some seconds since it loaded (`stuck`).
 * `reload` runs nothing: it waits until the page starts to load itself again. `refresh` loads a stuck page again.
 * Places are CSS pixels from the top left of the page's window.
 */
type Ask = { at: [number, number] } | { find: string[] } | { watch: { page: string; seq: number; find: string[] } };
type Reload = { reload: true } | { refresh: true };
type Rect = [number, number, number, number];
type Spot = { name: string; selector: string; rect: Rect };

const ANSWER_MS = 2500;
const FIND_MOST = 200;

const SCRIPT = `(async (ask) => {
  if (location.protocol === "chrome-error:") return { gone: true };
  const me = (globalThis[Symbol.for("brigadier.board")] ??= (() => {
    const kept = { page: Math.random().toString(36).slice(2), seq: 0, changes: [], wake: () => {} };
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
    return kept;
  })());

  const words = (text, most = 40) => { const t = String(text || "").replace(/\\s+/g, " ").trim(); return t.length > most ? t.slice(0, most - 1) + "…" : t; };
  const LANDMARK = { header: "Header", nav: "Navigation", footer: "Footer", main: "Main", aside: "Sidebar", form: "Form", dialog: "Dialog" };
  // As a person would say it: its label, the words it shows, its heading, its landmark, else as the browser pick names it.
  const nameOf = (el) => {
    const label = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title");
    if (label) return words(label);
    const tag = el.localName;
    if (/^(h[1-6]|button|a|label|summary|legend|figcaption|th|option)$/.test(tag)) { const t = words(el.innerText); if (t) return t; }
    if (/^(section|header|nav|form|article|aside|footer|main|dialog|fieldset)$/.test(tag)) {
      const heading = el.querySelector("h1,h2,h3,h4,h5,h6,legend");
      const t = heading && words(heading.innerText);
      if (t) return t;
    }
    if (LANDMARK[tag]) return LANDMARK[tag];
    if (el.children.length === 0 && /^(p|span|li|td|strong|em|small)$/.test(tag)) { const t = words(el.innerText, 32); if (t) return t; }
    const classes = typeof el.className === "string" ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).map((c) => "." + c).join("") : "";
    return tag + (el.id ? "#" + el.id : classes);
  };
  const selectorOf = (el) => {
    const parts = [];
    for (let at = el; at && at.nodeType === 1; at = at.parentElement) {
      if (at.id && document.querySelectorAll("#" + CSS.escape(at.id)).length === 1) { parts.unshift("#" + CSS.escape(at.id)); break; }
      if (at === document.body || at === document.documentElement) { parts.unshift(at.localName); break; }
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

  if (ask.at) {
    let el = document.elementFromPoint(ask.at[0], ask.at[1]);
    for (let inner; (inner = el?.shadowRoot?.elementFromPoint(ask.at[0], ask.at[1])) && inner !== el; ) el = inner;
    const chain = [];
    let last = null;
    for (let at = el; at && at !== document.body && at !== document.documentElement; at = at.parentElement ?? at.getRootNode().host) {
      const rect = rectOf(at);
      if (!rect || getComputedStyle(at).display === "contents") continue;
      // A wrapper the same size as what it holds is the same thing to a person: keep the outer one.
      if (last && String(last.rect) === String(rect)) chain.shift();
      last = { name: nameOf(at), selector: selectorOf(at), rect };
      chain.unshift(last);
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

/** A board frame's own page by its name, and only while it stays on this computer. */
function pageOf(top: Electron.WebFrameMain, name: string) {
  const frame = top.frames.find((each) => each.name === name);
  return frame && (loopback(frame.url) || frame.url.startsWith("mockup:")) ? frame : null;
}

async function ask(top: Electron.WebFrameMain, name: string, question: Ask) {
  const frame = pageOf(top, name);
  if (!frame) return null;
  // A server that's gone leaves the browser's own error page (it answers so below): the canvas shows the frame's picture.
  if ("find" in question) question = { find: question.find.slice(0, FIND_MOST).map(String) };
  if ("watch" in question) question = { watch: { page: String(question.watch.page), seq: Number(question.watch.seq) || 0, find: question.watch.find.slice(0, FIND_MOST).map(String) } };
  const said = (await Promise.race([
    frame.executeJavaScript(`${SCRIPT}(${JSON.stringify(question)})`).catch(() => null),
    new Promise((late) => setTimeout(late, ANSWER_MS, null)),
  ])) as Record<string, unknown> | null;
  if (!said) return null;
  if (said.gone === true) return { gone: true };
  const height = Number.isFinite(said.height) ? Number(said.height) : 0;
  const rects = Array.isArray(said.rects) ? said.rects.map(rect) : [];
  if ("at" in question) return { chain: spots(said.chain), height };
  const shown = { broken: said.broken === true, blank: said.blank === true, stuck: said.stuck === true };
  if ("find" in question) return { rects, height, ...shown };
  return { page: String(said.page), seq: Number(said.seq) || 0, changed: spots(said.changed), rects, height, ...shown };
}

/** Who waits for a page to load itself again, by its frame's name: the newest ask for a name ends the one before. */
const waiting = new WeakMap<Electron.WebContents, Map<string, (said: { reloading: true } | null) => void>>();
function reloading(contents: Electron.WebContents, name: string) {
  const names = waiting.get(contents) ?? new Map();
  if (!waiting.has(contents)) {
    waiting.set(contents, names);
    contents.on("did-start-navigation", ({ frame, url, isSameDocument }) => {
      if (!frame || isSameDocument || frame.url !== url) return;
      const { name } = frame;
      names.get(name)?.({ reloading: true });
      names.delete(name);
    });
  }
  names.get(name)?.(null);
  return new Promise<{ reloading: true } | null>((told) => names.set(name, told));
}

/** A board frame's page that has the keyboard keeps its keys from the app: its Escape is told, so Play can end. */
const heard = new WeakSet<Electron.WebContents>();
function hearEscape(contents: Electron.WebContents) {
  if (heard.has(contents)) return;
  heard.add(contents);
  contents.on("before-input-event", (_event, input) => {
    if (input.type === "keyDown" && input.key === "Escape" && contents.focusedFrame?.name.startsWith("board:")) contents.send("brigadier:board-escape");
  });
}

export function installMockupBoard(): void {
  handleFromApp("brigadier:mockup-board", (event, name: string, question: Ask | Reload) => {
    hearEscape(event.sender);
    if ("refresh" in question) return { refreshing: pageOf(event.sender.mainFrame, String(name))?.reload() === true };
    return "reload" in question ? reloading(event.sender, String(name)) : ask(event.sender.mainFrame, String(name), question);
  });
}
