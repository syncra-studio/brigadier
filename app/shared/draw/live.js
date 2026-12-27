/** Draws a page while its agent still writes it. The app sends its whole source so far, again and again: what is new in
 *  it is put into the page that stands, so nothing there is made anew. Until it's done the page can't be pressed (its
 *  body starts inert) and nothing of its own runs; then its scripts run once, in the same page. Loaded after kit.js. */
(() => {
  const FADE_MS = 250;
  /** After DOMContentLoaded's. */
  const LOAD_MS = 10;
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  /** What stands for each node of the last source. The kit and the page change what stands, so only sources are compared. */
  const made = new WeakMap();
  let last = document.createElement("body");
  let over = false;

  const runs = ({ name, value }) => /^on/i.test(name) || /^\s*javascript:/i.test(value);
  const same = (a, b) => a?.nodeType === b.nodeType && a.nodeName === b.nodeName;

  const create = (node, fresh) => {
    // Its place, till it may run.
    if (node.nodeName.toLowerCase() === "script") return document.createComment("");
    const live = document.importNode(node, false);
    if (!(live instanceof Element)) return live;
    for (const each of [...live.attributes]) if (runs(each)) live.removeAttribute(each.name);
    if (fresh && !still.matches) live.animate([{ opacity: 0, offset: 0 }], { duration: FADE_MS, easing: "ease-out" });
    return live;
  };
  const attributes = (old, node, live) => {
    for (const { name } of old.attributes) if (!node.hasAttribute(name)) live.removeAttribute(name);
    for (const each of node.attributes) if (old.getAttribute(each.name) !== each.value && !runs(each)) live.setAttribute(each.name, each.value);
  };
  /** Brings what stands in `live` from the source `old` to `node`; `fresh`: a new part of it fades in, not one in a part that does. */
  const patch = (old, node, live, fresh) => {
    const was = [...(old?.childNodes ?? [])];
    let before = null;
    [...node.childNodes].forEach((child, i) => {
      const kept = same(was[i], child);
      let own = kept ? made.get(was[i]) : create(child, fresh);
      if (!kept) {
        if (was[i]) made.get(was[i])?.remove();
        if (before?.parentNode === live) before.after(own);
        else if (before) live.append(own);
        else live.prepend(own);
      } else if (own instanceof Element) attributes(was[i], child, own);
      else if (own instanceof Text && own.data !== child.data) own.data = child.data;
      made.set(child, own);
      // The kit draws in a chart itself.
      if (own instanceof Element && !own.hasAttribute("data-chart")) patch(kept ? was[i] : null, child, own, fresh && kept);
      before = own;
    });
    for (const gone of was.slice(node.childNodes.length)) made.get(gone)?.remove();
  };
  /** The picked tab's part alone shows from the start, before the kit comes to it. */
  const tabs = () => {
    for (const list of last.querySelectorAll("[role=tablist]")) {
      const all = [...list.querySelectorAll("[role=tab]")];
      const picked = all.find((tab) => tab.ariaSelected === "true") ?? all[0];
      for (const tab of all) {
        const panel = document.getElementById(tab.getAttribute("aria-controls") ?? "");
        made.get(tab).ariaSelected = String(tab === picked);
        made.get(tab).tabIndex = tab === picked ? 0 : -1;
        if (panel && !panel.parentElement.closest("[data-snap]")) panel.hidden = tab !== picked;
      }
    }
  };

  /** Hands the page to itself: all that was held back, then its scripts, in their order. */
  const finish = () => {
    over = true;
    // The page has long loaded: what waits for that is called once its scripts have run.
    for (const at of [window, document]) {
      const add = at.addEventListener;
      at.addEventListener = (type, heard, ...more) => {
        if (type !== "DOMContentLoaded" && (type !== "load" || at !== window)) return add.call(at, type, heard, ...more);
        setTimeout(() => (heard.handleEvent ? heard.handleEvent(new Event(type)) : heard.call(at, new Event(type))), type === "load" ? LOAD_MS : 0);
      };
    }
    const scripts = [];
    for (const node of last.querySelectorAll("*")) {
      const live = made.get(node);
      if (live instanceof Comment) scripts.push([node, live]);
      else if (live) for (const each of node.attributes) if (runs(each)) live.setAttribute(each.name, each.value);
      if (live instanceof HTMLTemplateElement) live.innerHTML = node.innerHTML;
    }
    document.body.inert = false;
    // The kit reads the page anew, once those have run.
    dispatchEvent(new Event("change"));
    for (const [node, place] of scripts) {
      const script = document.createElement("script");
      for (const { name, value } of node.attributes) script.setAttribute(name, value);
      script.textContent = node.textContent;
      place.replaceWith(script);
    }
    setTimeout(() => window.onload?.(new Event("load")), LOAD_MS);
  };

  addEventListener("message", ({ source, data }) => {
    if (source !== parent || data?.brigadier !== 1 || data.type !== "draw" || over) return;
    const next = new DOMParser().parseFromString(`<!doctype html><body>${data.html}`, "text/html").body;
    patch(last, next, document.body, true);
    last = next;
    tabs();
    if (data.done) finish();
  });
})();
