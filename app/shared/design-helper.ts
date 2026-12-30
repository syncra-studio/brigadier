// What a design's page gets before its own scripts, on the desktop's frame and the phone's web view alike: the rules on
// what it may load, and the helper it draws with and talks to the app through (the messages are in design.ts).
// app/main has its own build of this file (package.json's `build`), so it imports nothing.

/** Anything over https, nothing on this computer, no frames, no way out. `'self'` is an old page's files beside it. */
export const DESIGN_CSP = [
  "default-src 'none'",
  "script-src 'self' https: data: blob: 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' https: data: blob: 'unsafe-inline'",
  "img-src 'self' https: data: blob:",
  "font-src 'self' https: data: blob:",
  "media-src 'self' https: data: blob:",
  "connect-src https: data: blob:",
  "form-action 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
].join("; ");

/**
 * The page's side. `mockup.design(name, mount)` offers a design, as `<section data-design="name">` does; only the one the
 * address names is mounted, all of a page with none. Fields with a name or an id are kept for when the page is shown
 * again, and so is what `mockup.save(json)` gets, read back as `mockup.saved`. `names()`, `height()` and `error()` are
 * for the app's own check.
 */
const helper = (pin: string) => String.raw`(() => {
  const asked = new URLSearchParams(location.hash.slice(1));
  const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const wanted = asked.get("design");
  const say = (message) => {
    const said = { mockup: 1, ...message };
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(said));
    else if (parent !== window) parent.postMessage(said, "*");
  };

  let broke = null;
  const fail = (message) => {
    if (broke !== null) return;
    broke = String(message).slice(0, 2000);
    say({ type: "error", message: broke });
  };
  addEventListener("error", ({ message }) => {
    // The browser's own note that a size is still settling, not a fault of the page.
    if (message && !message.startsWith("ResizeObserver loop")) fail(message);
  });
  addEventListener("unhandledrejection", ({ reason }) => fail(reason?.message ?? reason));

  // The sandbox has no storage, and only reading it throws: a harmless one, gone with the page.
  const store = () => {
    const kept = new Map();
    const own = {
      getItem: (key) => kept.get(String(key)) ?? null,
      setItem: (key, value) => void kept.set(String(key), String(value)),
      removeItem: (key) => void kept.delete(String(key)),
      clear: () => kept.clear(),
      key: (at) => [...kept.keys()][at] ?? null,
      get length() { return kept.size; },
    };
    return new Proxy(own, {
      get: (_, key) => (key in own ? own[key] : kept.get(key)),
      set: (_, key, value) => (kept.set(key, String(value)), true),
      deleteProperty: (_, key) => (kept.delete(key), true),
    });
  };
  for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(window, name, { value: store() });
  Object.defineProperty(document, "cookie", { get: () => "", set() {} });

  // The one way to this computer that no rule on the page's requests sees.
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) delete window[name];

  // A field that focuses itself as it mounts would take the keyboard from the chat.
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (...how) { if (document.hasFocus()) focus.apply(this, how); };

  // They answer with a promise, which an effect written as one line hands React as its clean-up: the page would die of it.
  for (const [on, names] of [[Element.prototype, ["scroll", "scrollTo", "scrollBy", "scrollIntoView"]], [window, ["scroll", "scrollTo", "scrollBy"]]])
    for (const name of names) {
      const own = on[name];
      on[name] = function (...how) { own.apply(this, how); };
    }

  const sheet = (css) => { const made = new CSSStyleSheet(); made.replaceSync(css); return made; };
  if (wanted !== null) document.adoptedStyleSheets.push(sheet("[data-design]:not([data-design=" + JSON.stringify(wanted.trim()) + " i]) { display: none !important; }"));

  const other = (el) => {
    const owner = el?.closest?.("[data-design]");
    return Boolean(owner) && (wanted === null || !same(owner.dataset.design, wanted));
  };
  const offered = [];
  let mounted = false;
  const design = (name, mount) => {
    offered.push(String(name).trim());
    if (wanted === null || mounted || !same(String(name), wanted)) return;
    mounted = true;
    let root, began = 0;
    const start = () => {
      root?.remove();
      began = performance.now();
      root = document.createElement("div");
      root.dataset.design = wanted.trim();
      root.dataset.mounted = "";
      document.body.append(root);
      mount(root);
    };
    if (document.body) start();
    else addEventListener("DOMContentLoaded", start);
    // A framework takes everything away when something throws: it starts again, unless it was starting.
    addEventListener("error", () => setTimeout(() => ready && !root.hasChildNodes() && performance.now() - began > 1000 && start()));
  };
  const names = () => [...offered, ...[...document.querySelectorAll("[data-design]:not([data-mounted])")].map((each) => each.dataset.design.trim())];

  // What the user did, for when the page is shown again: the frame's own name is there before the page's scripts run.
  let saved = null, waited = {}, kept = {}, last;
  try {
    const before = JSON.parse(window.name);
    waited = { ...before.fields };
    saved = before.saved ?? null;
  } catch {}
  kept = { ...waited };
  const ticks = (el) => el.type === "radio" || el.type === "checkbox";
  const keyOf = (el, at) => (el.hasAttribute("value") ? el.value : String(at));
  const fields = () => {
    const found = new Map();
    for (const el of document.querySelectorAll("input, select, textarea")) {
      const name = el.name || el.id;
      if (name && !["hidden", "submit", "button", "reset", "image", "file", "password"].includes(el.type) && !other(el)) found.set(name, [...(found.get(name) ?? []), el]);
    }
    return found;
  };
  const valueOf = (all) =>
    ticks(all[0]) ? all.flatMap((el, at) => (el.checked ? [keyOf(el, at)] : [])) : all[0].multiple ? [...all[0].selectedOptions].map((each) => each.value) : all[0].value;
  // Once for each name, also for fields a script builds later, and as the user would, so a component's own state follows.
  const restore = () => {
    for (const [name, all] of fields()) {
      if (!Object.hasOwn(waited, name)) continue;
      const value = waited[name], [el] = all;
      // A list whose choices aren't there yet waits for them.
      if (el.localName === "select" && ![value].flat().every((each) => [...el.options].some((option) => option.value === each))) continue;
      delete waited[name];
      if (ticks(el)) {
        all.forEach((each, at) => {
          const on = value.includes(keyOf(each, at));
          if (each.checked === on || (each.type === "radio" && !on)) return;
          if (each.disabled) each.checked = on;
          else each.click();
        });
        continue;
      }
      if (String(valueOf(all)) === String(value)) continue;
      if (el.multiple) for (const option of el.options) option.selected = value.includes(option.value);
      // Past a component's own setter, which would take the change for its own and say nothing.
      else Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value);
      for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
    }
  };
  let syncing = 0;
  const sync = () => {
    clearTimeout(syncing);
    syncing = 0;
    if (!ready) return;
    // A step of a form that has gone keeps its fields too.
    for (const [name, all] of fields()) if (!Object.hasOwn(waited, name)) kept[name] = valueOf(all);
    const now = JSON.stringify({ fields: kept, saved });
    last ??= now;
    if (last === now) return;
    window.name = last = now;
    // shortcut: past what the app takes, it lasts only as long as this frame.
    if (now.length <= 131072) say({ type: "state", state: now });
  };
  const later = () => (syncing ||= setTimeout(sync, 100));
  for (const type of ["input", "change", "click", "keyup"]) addEventListener(type, later);
  addEventListener("input", ({ isTrusted, target }) => isTrusted && delete waited[target.name || target.id], true);
  addEventListener("pagehide", sync);
  const save = (json) => {
    saved = JSON.parse(JSON.stringify(json ?? null));
    later();
  };

  // How tall the design itself is, whatever its frame's height. One that is only a fixed layer is as tall as its screen.
  const height = () => {
    const { body } = document;
    if (!body) return 0;
    const range = document.createRange();
    range.selectNodeContents(body);
    let low = 0;
    const flows = [...body.children].filter((each) => !/^(script|style|link|template)$/.test(each.localName) && getComputedStyle(each).position !== "fixed");
    for (const each of flows) {
      const box = each.getBoundingClientRect();
      if (!box.height && !each.scrollHeight) continue;
      const style = getComputedStyle(each);
      low = Math.max(low, box.top + Math.max(box.height, style.overflowY === "visible" ? each.scrollHeight : 0) + (parseFloat(style.marginBottom) || 0));
    }
    if (body.childNodes.length > body.children.length && flows.length === body.children.length) low = Math.max(low, range.getBoundingClientRect().bottom);
    // A 100vh body can add padding on every resize. Only its content can ask for more than one screen.
    const bodyHeight = Math.min(body.getBoundingClientRect().height, innerHeight);
    if (low + scrollY < 1 && !bodyHeight) return innerHeight;
    const style = getComputedStyle(body);
    const around = (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.marginBottom) || 0);
    return Math.ceil(Math.max(low + scrollY + around, bodyHeight));
  };

  // A design made from an app's own CSS often has its rule that the window never scrolls, which played, in a frame shorter than it, would cut it off.
  const unlock = () => {
    const [page, body] = [document.documentElement, document.body].map((el) => getComputedStyle(el).overflowY);
    if (/hidden|clip/.test(page === "visible" ? body : page)) document.adoptedStyleSheets.push(sheet("html { overflow: hidden auto !important; } body { overflow: visible !important; }"));
  };

  let ready = false, told = 0;
  // The app makes the frame as tall as this says, which itself grows a design sized by its window: that growth is told
  // once after things settle, never followed, or it would never end.
  let wide = innerWidth, tall = innerHeight, was = 0, owed = true, settling = 0;
  const tell = () => {
    const h = height();
    if (Math.abs(h - told) >= 1) say({ type: "size", h: (told = h) });
  };
  const resized = () => {
    if (!ready || !innerWidth || !innerHeight) return;
    const h = height(), more = innerHeight - tall, own = innerWidth === wide && more > 0 && h - was >= more - 1;
    if (innerWidth !== wide || !more) owed = true;
    [wide, tall, was] = [innerWidth, innerHeight, h];
    clearTimeout(settling);
    if (!own) tell();
    else if (owed) settling = setTimeout(() => { owed = false; tell(); }, 100);
  };

  // Numbered pins, outside the body so the page's own code and height don't meet them.
  const layer = document.createElement("div");
  const pinned = layer.attachShadow({ mode: "closed" });
  const pins = (list) => {
    pinned.adoptedStyleSheets = [
      sheet(":host { all: initial; position: absolute; left: 0; top: 0; z-index: 2147483647; pointer-events: none; color-scheme: light; }" +
        "b { position: absolute; display: flex; width: 24px; height: 24px; align-items: center; justify-content: center; translate: 0 -100%; border-radius: 50% 50% 50% 3px; background: ${pin}; color: Canvas; outline: 1px solid Canvas; font: 600 12px system-ui; }" +
        list.map(({ x, y }, at) => "b:nth-of-type(" + (at + 1) + ") { left: " + Number(x) + "px; top: " + Number(y) + "px; }").join("")),
    ];
    pinned.replaceChildren(...list.map(({ n }) => Object.assign(document.createElement("b"), { textContent: n })));
    if (list.length && !layer.isConnected) document.documentElement.append(layer);
  };

  // What lies under a spot, innermost first, in words an agent can find in its source.
  const under = (x, y) => {
    let el = document.elementFromPoint(x - scrollX, y - scrollY);
    for (let inner; (inner = el?.shadowRoot?.elementFromPoint(x - scrollX, y - scrollY)) && inner !== el; ) el = inner;
    const said = [];
    for (; el && el !== document.body && el !== document.documentElement && said.length < 4; el = el.parentElement ?? el.getRootNode().host) {
      if (el.closest("svg") && el.localName !== "svg") continue;
      const words = (text) => (text ?? "").replace(/\s+/g, " ").trim();
      const all = words(el.innerText);
      const name = words(el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title") || el.getAttribute("placeholder")) ||
        (all.length <= 60 ? all : words(el.querySelector("h1, h2, h3, h4, h5, h6, legend")?.innerText)).slice(0, 60);
      const what = (el.getAttribute("role") || el.localName) + (name ? " " + JSON.stringify(name) : "");
      if (/^(div|span|g)$/.test(what) || said.some((each) => name && each.endsWith(JSON.stringify(name)))) continue;
      said.push(what);
    }
    return said.join(" in ").slice(0, 2000);
  };

  let canvas = false;
  const still = sheet("*, *::before, *::after { animation-play-state: paused !important; }");
  addEventListener("message", ({ data }) => {
    if (typeof data === "string") try { data = JSON.parse(data); } catch { return; }
    if (data?.mockup !== 1) return;
    if (data.type === "canvas") canvas = data.on;
    if (data.type === "pause") document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter((each) => each !== still), ...(data.on ? [still] : [])];
    if (data.type === "pins") pins(data.pins ?? []);
    else if (data.type === "scroll") {
      const go = () => scrollTo({ top: Number(data.y), behavior: "instant" });
      go();
      // Its frame may not be short again yet, with nothing to scroll.
      if (scrollY < data.y - 1) {
        addEventListener("resize", go, { once: true });
        setTimeout(() => removeEventListener("resize", go), 500);
      }
    }
    else if (data.type === "spot") say({ type: "at", x: data.x, y: data.y, under: under(data.x, data.y) });
  });

  addEventListener("scroll", () => ready && say({ type: "scroll", y: scrollY }));

  const elOf = (event) => event.composedPath().find((each) => each.nodeType === 1);
  const scrolls = (el, dx, dy) => {
    for (; el; el = el.parentElement ?? el.getRootNode().host) {
      const root = el === document.scrollingElement, { overflowX, overflowY } = getComputedStyle(el);
      if ((root || /auto|scroll/.test(overflowY)) && ((dy > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) || (dy < 0 && el.scrollTop > 0))) return true;
      if ((root || /auto|scroll/.test(overflowX)) && ((dx > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) || (dx < 0 && el.scrollLeft > 0))) return true;
    }
    return false;
  };
  // Passive: a page that hangs must not hold the scroll of the chat under it, which the browser passes on itself.
  // Heard first and told once the page has had it, so one that keeps it from the window still moves the canvas.
  addEventListener("wheel", (event) => {
    const unit = event.deltaMode === 1 ? 16 : 1, dx = event.deltaX * unit, dy = event.deltaY * unit;
    const zooms = event.ctrlKey || event.metaKey;
    if (!zooms && scrolls(elOf(event), dx, dy)) return;
    setTimeout(() => {
      if (event.defaultPrevented && !(canvas && zooms)) return;
      say({ type: "wheel", x: event.clientX, y: event.clientY, dx, dy, ctrl: event.ctrlKey, meta: event.metaKey });
    });
  }, { passive: true, capture: true });
  // A press in a frame never reaches the canvas outside it.
  let drag;
  // Let go before the app has taken the keyboard, which it does as Space goes down.
  addEventListener("keyup", (event) => canvas && event.code === "Space" && say({ type: "hand", down: false }), true);
  addEventListener("pointerdown", (event) => {
    if (!canvas || event.button !== 1) return say({ type: "focus" });
    event.preventDefault();
    event.target.setPointerCapture(event.pointerId);
    drag = event;
  }, true);
  addEventListener("pointermove", (event) => {
    if (event.pointerId !== drag?.pointerId || !(event.buttons & 4)) return;
    // The screen's pixels: the frame itself moves under the pointer.
    say({ type: "pan", dx: event.screenX - drag.screenX, dy: event.screenY - drag.screenY });
    drag = event;
  }, true);
  addEventListener("lostpointercapture", () => {
    if (drag) say({ type: "pan", dx: 0, dy: 0, end: true });
    drag = null;
  }, true);
  addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.altKey) return;
    const cmd = event.ctrlKey || event.metaKey, shift = event.shiftKey;
    const typed = elOf(event)?.closest("input, textarea, select, [contenteditable]");
    if (canvas && (cmd ? event.code === "Digit0" || /^[-_=+]$/.test(event.key) : !typed && (shift ? event.code === "Digit1" : /^c$/i.test(event.key)))) {
      event.preventDefault();
      say({ type: "press", key: event.key, code: event.code, cmd, shift });
    }
    if (cmd || shift) return;
    if (canvas && event.code === "Space" && !elOf(event)?.closest("button, a, input, select, textarea, [contenteditable], [role=button]")) {
      event.preventDefault();
      if (!event.repeat) say({ type: "hand", down: true });
      return;
    }
    const arrow = event.key === "ArrowLeft" || event.key === "ArrowRight";
    if (event.key !== "Escape" && !arrow) return;
    if (arrow && elOf(event)?.closest("input, textarea, select, video, audio, [contenteditable], [role=slider], [role=listbox], [role=menu]")) return;
    say({ type: "key", key: event.key });
  });
  // No link leaves the page by itself: the app asks, then opens a site's in the browser.
  addEventListener("click", (event) => {
    const href = elOf(event)?.closest("a[href], area[href]")?.getAttribute("href").trim();
    if (event.defaultPrevented || !href || href.startsWith("#")) return;
    event.preventDefault();
    let to;
    try { to = new URL(href, document.baseURI); } catch { return; }
    if (/^https?:$/.test(to.protocol)) say({ type: "link", url: to.href });
  });

  Object.defineProperty(window, "mockup", { value: Object.freeze({ design, save, get saved() { return saved; }, names, height, error: () => broke }) });

  addEventListener("DOMContentLoaded", () => {
    restore();
    if (!Object.keys(waited).length) return;
    const more = new MutationObserver(() => {
      restore();
      if (!Object.keys(waited).length) more.disconnect();
    });
    more.observe(document.body, { childList: true, subtree: true });
  });
  addEventListener("load", async () => {
    await Promise.race([document.fonts.ready, new Promise((late) => setTimeout(late, 1000))]);
    try { pins(JSON.parse(asked.get("pins")) ?? []); } catch {}
    unlock();
    ready = true;
    told = was = height();
    sync();
    say({ type: "ready", h: told });
    const boxes = new ResizeObserver(resized);
    const watch = () => { boxes.disconnect(); boxes.observe(document.body); for (const each of document.body.children) boxes.observe(each); };
    new MutationObserver(watch).observe(document.body, { childList: true });
    watch();
  });
})()`;

/** A page's HTML with the helper first, so nothing of the page's runs before it. `pin` is the app's colour for its pins. */
export const withHelper = (html: string, pin: string): string => `<!doctype html><script>${helper(pin)}</script>${html.replace(/^\uFEFF/, "")}`;
