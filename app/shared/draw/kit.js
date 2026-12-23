/** The page's side of a drawing: it tells the app the page's height, answers, state and first error, and gives the
 *  page `brigadier`. It only offers values: Send and Skip are the app's own. Loaded in the head, before the page. */
(() => {
  const NARROW = 480;
  const STATE_BYTES = 16384;
  /** A picture this wide or high opens large at a press; a smaller one, an icon or a logo, is part of what it's in. */
  const OPENS = 120;
  const SKIPPED = ["hidden", "submit", "button", "reset", "image", "file", "password"];
  const root = document.documentElement;
  const post = (type, more) => parent.postMessage({ brigadier: 1, type, ...more }, "*");

  const extra = new Map();
  const theme = new CSSStyleSheet();
  /** What the kit wrote in a slider's output, so words the page puts there are left alone. */
  const written = new WeakMap();
  /** The error line shown for each control, by its name. */
  const errors = new Map();
  let errorCount = 0;
  let fields = {};
  let loaded = false;
  let locked = false;
  let viewer = false;
  let checked = false;
  let failed = false;
  let waiting = 0;
  const sent = {};

  /** Posts only what changed. */
  const tell = (type, more) => {
    const text = JSON.stringify(more);
    if (sent[type] === text) return;
    sent[type] = text;
    post(type, more);
  };
  const fail = (message) => {
    if (failed) return;
    failed = true;
    post("error", { message: String(message).slice(0, 2000) });
  };
  addEventListener("error", ({ message }) => {
    // The browser's own note that a size is still settling, not a fault of the page.
    if (message && !message.startsWith("ResizeObserver loop")) fail(message);
  });
  addEventListener("unhandledrejection", ({ reason }) => fail(reason?.message ?? reason));

  const tick = (el) => el.type === "radio" || el.type === "checkbox";
  const seen = (el) => !el.matches(":disabled") && el.checkVisibility();
  /** Every control that can answer, by its name, in the page's order. */
  const controls = () => {
    const found = new Map();
    for (const el of document.querySelectorAll("input, select, textarea")) {
      const name = el.name || el.id;
      if (name && !SKIPPED.includes(el.type)) found.set(name, [...(found.get(name) ?? []), el]);
    }
    return found;
  };

  const text = (node) => (node?.textContent ?? "").replace(/\s+/g, " ").trim();
  /** An element's own words, without the control, hint and error in it. */
  const words = (node) => {
    const copy = node?.cloneNode(true);
    copy?.querySelectorAll("input, select, textarea, output, button, small, .error").forEach((each) => each.remove());
    return (text(copy) || text(node)).replace(/\s*(\*|:)$/, "");
  };
  /** The label around or for a control. Around an output too, the browser may give it to that instead. */
  const labelled = (el) => el.labels?.[0] ?? el.closest("label");
  const named = (el) =>
    (el?.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => id && words(document.getElementById(id))).filter(Boolean).join(" ") ||
    el?.getAttribute("aria-label");
  const groupOf = (el) => el.closest("fieldset, [role=radiogroup], [role=group]");
  const isGroup = (all) => all[0].type === "radio" || (all.length > 1 && tick(all[0]));
  const labelOf = (all, name) => {
    const [el] = all;
    if (!isGroup(all)) return named(el) || words(labelled(el)) || el.placeholder || name;
    const group = groupOf(el);
    return named(group) || words(group?.querySelector("legend")) || name;
  };
  const dated = (value, options) => (value ? new Date(value).toLocaleString(undefined, options) : "");
  /** What the user sees in a control. */
  const valueOf = (all) => {
    const [el] = all;
    if (isGroup(all)) return all.filter((each) => each.checked).map((each) => named(each) || words(labelled(each)) || each.value).join(", ");
    if (tick(el)) return el.checked ? "Yes" : "No";
    if (el.localName === "select") return [...el.selectedOptions].filter((option) => option.value).map(text).join(", ");
    if (el.type === "date") return dated(el.value, { dateStyle: "long", timeZone: "UTC" });
    if (el.type === "datetime-local") return dated(el.value, { dateStyle: "long", timeStyle: "short" });
    if (el.type === "range") return text(labelled(el)?.querySelector("output")) || el.value;
    return el.value.trim();
  };
  /** Why a control can't be sent yet, or nothing. */
  const wrongWith = (all) => {
    const group = isGroup(all);
    // Of several checkboxes with one name, a required one asks for at least one of them.
    if (group && all[0].type === "checkbox") return all.some((el) => el.required) && !all.some((el) => el.checked) ? "Choose at least one." : "";
    const el = all.find((each) => !each.validity.valid);
    if (!el) return all[0].required && !all[0].value.trim() ? "Fill this in." : "";
    if (el.validity.customError || !el.validity.valueMissing) return (el.validity.patternMismatch && el.title) || el.validationMessage;
    return group || el.localName === "select" ? "Choose one." : tick(el) ? "Tick this to go on." : "Fill this in.";
  };

  const showError = (name, all, message) => {
    const [el] = all;
    const old = errors.get(name);
    if (!message) {
      if (!old) return;
      for (const each of all) for (const attribute of ["aria-invalid", "aria-errormessage"]) each.removeAttribute(attribute);
      old.remove();
      errors.delete(name);
      return;
    }
    const line = old ?? Object.assign(document.createElement("span"), { id: `brigadier-error-${(errorCount += 1)}`, className: "error" });
    errors.set(name, line);
    for (const each of all) {
      each.setAttribute("aria-invalid", "true");
      each.setAttribute("aria-errormessage", line.id);
    }
    if (line.textContent !== message) line.textContent = message;
    if (line.isConnected) return;
    const place = isGroup(all) ? groupOf(el) : (el.closest(".field") ?? (tick(el) ? null : el.closest("label")));
    if (place) place.append(line);
    else (el.closest("label") ?? el).after(line);
  };

  const keyOf = (el, index) => (el.hasAttribute("value") ? el.value : String(index));
  const keep = (all) => (tick(all[0]) ? all.flatMap((el, index) => (el.checked ? [keyOf(el, index)] : [])) : all[0].multiple ? [...all[0].selectedOptions].map((option) => option.value) : all[0].value);
  /** Puts back what was kept, once for each name, also for controls a script builds later. */
  const restore = (found) => {
    for (const [name, all] of found) {
      const kept = fields[name];
      if (kept === undefined) continue;
      const now = (el) => (tick(el) ? el.checked : keep([el]).toString());
      const before = all.map(now);
      all.forEach((el, index) => {
        if (tick(el)) el.checked = kept.includes(keyOf(el, index));
        else if (el.multiple) for (const option of el.options) option.selected = kept.includes(option.value);
        else if (el.localName !== "select" || [...el.options].some((option) => option.value === kept)) el.value = kept;
      });
      // A list whose choices aren't there yet waits for them.
      if (all[0].localName === "select" && keep(all).toString() !== kept.toString()) continue;
      delete fields[name];
      // As a press would: a radio that lost its dot says nothing.
      const changed = all.filter((el, index) => now(el) !== before[index] && (el.type !== "radio" || el.checked));
      for (const el of changed) for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
    }
  };

  /** Marks the pictures a press opens in the app's viewer, where it has one. */
  const openable = () => {
    for (const each of document.images) {
      const { width, height } = each.getBoundingClientRect();
      const opens = viewer && Math.max(width, height) >= OPENS && !each.closest("button, a");
      if (opens === each.hasAttribute("data-opens")) continue;
      each.toggleAttribute("data-opens", opens);
      if (opens) Object.assign(each, { tabIndex: 0, role: "button" });
      else for (const name of ["tabindex", "role"]) each.removeAttribute(name);
    }
  };
  /** A press on such a picture: large in the app, with the page's others. In a choice it chooses nothing. */
  const view = (event) => {
    const all = [...document.querySelectorAll("img[data-opens]")];
    const at = all.indexOf(event.target);
    if (at < 0 || event.defaultPrevented) return;
    event.preventDefault();
    post("picture", { at, images: all.map(({ alt, src }) => ({ name: alt.slice(0, 200), url: src })) });
  };

  const size = () => {
    root.toggleAttribute("data-narrow", innerWidth < NARROW);
    // Out of view it has no height to tell.
    if (!document.body?.checkVisibility()) return;
    openable();
    // With the room a sideways scrollbar takes.
    tell("height", { px: Math.ceil(document.body.getBoundingClientRect().height) + Math.max(0, innerHeight - root.clientHeight), wide: Boolean(document.querySelector(".full")) });
  };

  const sync = () => {
    waiting = 0;
    // A page the app has put out of view has nothing visible to read.
    if (locked || !document.body.checkVisibility()) return;
    restore(controls());
    const found = controls();
    for (const [el] of found.values()) {
      // Without a last day, a year takes six digits.
      if (el.type === "date") el.max ||= "9999-12-31";
      else if (el.type === "datetime-local") el.max ||= "9999-12-31T23:59";
      const output = el.type === "range" && labelled(el)?.querySelector("output");
      if (!output || ![written.get(output) ?? "", el.value].includes(output.textContent)) continue;
      written.set(output, el.value);
      if (output.textContent !== el.value) output.textContent = el.value;
    }
    const values = [];
    const state = {};
    let valid = true;
    for (const [name, every] of found) {
      state[name] = keep(every);
      const all = every.filter(seen);
      const wrong = all.length ? wrongWith(all) : "";
      if (wrong) valid = false;
      if (checked) showError(name, every, wrong);
      if (all.length) values.push({ name, label: labelOf(all, name), value: valueOf(all) });
    }
    for (const name of errors.keys()) if (!found.has(name)) showError(name, [], "");
    for (const [name, each] of extra) values.push({ name, ...each });
    tell("values", { values, valid });
    const now = JSON.stringify({ fields: { ...state, ...fields }, saved: brigadier.saved });
    if (sent.kept === undefined) sent.kept = now;
    // shortcut: words past the cap aren't kept over a reload; they are still sent.
    if (sent.kept === now || new TextEncoder().encode(now).length > STATE_BYTES) return;
    sent.kept = now;
    // The frame's own name outlives a reload, and is there before the page's scripts run.
    window.name = now;
    post("state", { state: now });
  };
  // Not a frame callback: those stop while the page is scrolled out of view.
  const later = () => (waiting ||= setTimeout(sync));

  const load = (state) => {
    if (loaded || !state) return;
    try {
      const kept = JSON.parse(state);
      fields = kept.fields ?? {};
      brigadier.saved = kept.saved ?? null;
      loaded = true;
    } catch {
      // Not a state of ours: the page starts fresh.
    }
  };
  const paint = (next) => {
    if (!next) return;
    theme.replaceSync(`:root{color-scheme:${next.scheme};${Object.entries(next.vars).map(([name, value]) => `${name}:${value};`).join("")}}`);
  };

  window.brigadier = {
    /** What the page saved last, or null. */
    saved: null,
    /** Keeps the page's own state (any JSON) for when it is shown again. */
    save(state) {
      if (new TextEncoder().encode(JSON.stringify(state ?? null)).length > STATE_BYTES / 2) throw new Error("brigadier.save: keep the state under 8 KB");
      brigadier.saved = state ?? null;
      later();
    },
    /** Adds a value to the answer that no control holds; an empty one takes it out. */
    value(name, label, value) {
      if (value === undefined || value === null || value === "") extra.delete(name);
      else extra.set(name, { label: String(label), value: String(value) });
      later();
    },
    /** Sends a question to the chat as the user's; call it from a press. */
    ask(text) {
      const words = String(text ?? "").trim();
      if (words) post("ask", { text: words });
    },
  };

  load(window.name);
  document.adoptedStyleSheets.push(theme);
  size();
  // Nothing in the page may leave it: Enter in a field is no Send.
  addEventListener("submit", (event) => event.preventDefault());
  addEventListener("input", ({ isTrusted, target }) => isTrusted && delete fields[target.name || target.id]);
  addEventListener("click", view);
  addEventListener("keydown", (event) => (event.key === "Enter" || event.key === " ") && view(event));
  for (const type of ["input", "change", "click", "keyup"]) addEventListener(type, later);

  addEventListener("message", ({ source, data }) => {
    if (source !== parent || data?.brigadier !== 1) return;
    if (data.type === "init") {
      paint(data.theme);
      load(data.state);
      viewer = data.pictures === true;
      size();
      // The app waits for values after init, also when nothing changed.
      delete sent.values;
      sync();
    } else if (data.type === "theme") paint(data.theme);
    else if (data.type === "check") {
      checked = true;
      sync();
      document.querySelector("[aria-invalid=true]:not(:disabled)")?.focus();
    } else if (data.type === "lock") {
      locked = true;
      document.body.inert = true;
    }
  });

  addEventListener("DOMContentLoaded", () => {
    new MutationObserver(later).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden", "disabled", "class", "style", "open", "required"] });
    // Also as the app puts the page back in view: what it couldn't read there is read now.
    new ResizeObserver(() => {
      size();
      later();
    }).observe(document.body);
    post("ready");
    size();
    sync();
  });
})();
