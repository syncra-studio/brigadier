/** The page's side of a drawing: it tells the app the page's height, answers, state and first error, and gives the
 *  page `brigadier`. It only offers values: Send and Skip are the app's own. Loaded in the head, before the page. */
(() => {
  const NARROW = 480;
  const STATE_BYTES = 16384;
  /** A picture this wide or high opens large at a press; a smaller one, an icon or a logo, is part of what it's in. */
  const OPENS = 120;
  const SKIPPED = ["hidden", "submit", "button", "reset", "image", "file", "password"];
  /** As high as a page may be before its agent is told, in the chat and on a phone: the full view has room for more. */
  const MOST_HIGH = [360, 520];
  /** A form's questions stand one under another on a phone, its picture choices too. */
  const MOST_FORM = 800;
  /** An empty side this high and wide is told too: a part of the page's width. */
  const EMPTY_HIGH = 110;
  const EMPTY_WIDE = 0.36;
  /** What a finger needs: a control this wide and high, and this far from the next. */
  const FINGER = 44;
  const APART = 8;
  /** The longest a page may take to settle before its height is told, and how long a value glides. */
  const SETTLE_MS = 1200;
  const GLIDE_MS = 250;
  const NUMBER = /-?\d[\d,]*(?:\.\d+)?/;
  const root = document.documentElement;
  /** Loaded on its own, out of sight, to be looked over before the user sees it (crates/cli/src/draw.rs). */
  const looked = location.protocol === "mockup:" && parent === window;
  const coarse = matchMedia("(pointer: coarse)");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const post = (type, more) => parent.postMessage({ brigadier: 1, type, ...more }, "*");

  const extra = new Map();
  const theme = new CSSStyleSheet();
  /** What the kit wrote in a slider's output, so words the page puts there are left alone. */
  const written = new WeakMap();
  /** The error line shown for each control, by its name. */
  const errors = new Map();
  let errorCount = 0;
  let fields = {};
  /** The tab picked in each tablist, in the page's order. */
  let tabs = [];
  /** The same for its buttons' aria-pressed. */
  let pressed = [];
  let loaded = false;
  let settled = false;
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
  /** An element's own words, without the control, hint, tag and error in it. */
  const words = (node) => {
    const copy = node?.cloneNode(true);
    copy?.querySelectorAll("input, select, textarea, output, button, small, .tag, .error").forEach((each) => each.remove());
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

  const presses = () => [...document.querySelectorAll("button[aria-pressed]")];
  /** Presses what was pressed, so the page's own script follows: first those on, as one of a few lets the others go itself. */
  const pressAgain = () => {
    if (!pressed.length || !presses().length) return;
    const kept = pressed.splice(0);
    for (const on of ["true", "false"]) kept.forEach((was, at) => was === on && presses()[at]?.ariaPressed !== on && presses()[at]?.click());
    hideTip();
  };

  /** Puts a table's rows in the order of the column `th` heads, the other way at a second press. */
  const sort = (th) => {
    const [body] = th.closest("table").tBodies;
    const way = th.ariaSort === "ascending" ? -1 : 1;
    const words = (row) => row.cells[th.cellIndex].textContent.trim();
    const number = (row) => Number(words(row).replace(/[^\d.-]/g, ""));
    const order = (a, b) => (th.matches(".num") ? number(a) - number(b) : words(a).localeCompare(words(b)));
    body.append(...[...body.rows].sort((a, b) => way * order(a, b)));
    th.parentElement.querySelector("[aria-sort]")?.removeAttribute("aria-sort");
    th.ariaSort = way > 0 ? "ascending" : "descending";
  };

  /** Marks the pictures a press opens. */
  const openable = () => {
    for (const each of document.images) {
      const { width, height } = each.getBoundingClientRect();
      // One in a part that is hidden counts by its own size; one in a row is there to be looked at.
      const large = Math.max(width || each.naturalWidth, height || each.naturalHeight) >= OPENS || each.closest("[data-snap]");
      const opens = Boolean(large && !each.closest("button, a, .picked"));
      if (opens === each.hasAttribute("data-opens")) continue;
      each.toggleAttribute("data-opens", opens);
      if (opens) Object.assign(each, { tabIndex: 0, role: "button" });
      else for (const name of ["tabindex", "role"]) each.removeAttribute(name);
    }
  };
  /** The picture opened where the app has no viewer: as large as the page allows, till the next press. That lands on the clear cover it is in, on nothing under it. */
  let over = null;
  const lay = async (pressed) => {
    const { alt, src } = pressed;
    const { top, bottom } = pressed.getBoundingClientRect();
    const picture = Object.assign(document.createElement("img"), { alt, src });
    const cover = Object.assign(document.createElement("div"), { id: "brigadier-large", popover: "manual" });
    cover.append(picture);
    // iOS takes a press outside the picture only where the cover itself listens.
    cover.addEventListener("click", view);
    over = cover;
    await picture.decode().catch(() => {});
    if (over !== cover) return;
    root.append(cover);
    // iOS before 17 has no popovers: there it is shown in the page itself.
    cover.togglePopover?.(true);
    const { width, height } = picture.getBoundingClientRect();
    picture.attributeStyleMap.set("left", CSS.px((root.clientWidth - width) / 2));
    picture.attributeStyleMap.set("top", CSS.px(clamp(0, (top + bottom - height) / 2, innerHeight - height)));
  };
  /** A press on such a picture: large in the app, with the page's others. In a choice it chooses nothing. */
  const view = (event) => {
    if (over) {
      event.preventDefault();
      over.remove();
      over = null;
      return;
    }
    const all = [...document.querySelectorAll("img[data-opens]")];
    const at = all.indexOf(event.target);
    if (at < 0 || event.defaultPrevented) return;
    event.preventDefault();
    if (!viewer) return void lay(event.target);
    post("picture", { at, images: all.map(({ alt, src }) => ({ name: alt.slice(0, 200), url: src })) });
  };

  /** The words shown over what is pointed at or focused: a [data-tip], or a point of a chart. */
  const tip = Object.assign(document.createElement("div"), { id: "brigadier-tip", className: "tip", popover: "manual", role: "tooltip", hidden: true });
  let tipped = null;
  const clamp = (low, value, high) => Math.max(low, Math.min(value, high));
  /** Shows the tip where `at` says, given its size; kept inside the page. */
  const showTip = (at) => {
    if (!tip.isConnected) root.append(tip);
    tip.hidden = false;
    // iOS before 17 has no popovers: there it is shown in the page itself.
    tip.togglePopover?.(true);
    const { width, height } = tip.getBoundingClientRect();
    const [x, y] = at(width, height);
    tip.attributeStyleMap.set("left", CSS.px(clamp(0, x, root.clientWidth - width)));
    tip.attributeStyleMap.set("top", CSS.px(clamp(0, y, innerHeight - height)));
  };
  const hideTip = () => {
    if (!tip.hidden) tip.togglePopover?.(false);
    tip.hidden = true;
    tipped?.removeAttribute("aria-describedby");
    tipped = null;
  };
  const tipFor = (node) => {
    const on = node?.closest?.("[data-tip]");
    if (on === tipped && on) return;
    hideTip();
    if (!on?.dataset.tip) return;
    tipped = on;
    tip.textContent = on.dataset.tip;
    on.setAttribute("aria-describedby", tip.id);
    const box = on.getBoundingClientRect();
    showTip((width, height) => [box.left + (box.width - width) / 2, box.top >= height ? box.top - height : box.bottom]);
  };

  const listOf = (tab) => tab?.closest("[role=tablist]");
  const tabsOf = (list) => [...list.querySelectorAll("[role=tab]")].filter((tab) => listOf(tab) === list);
  const picked = (tab) => tab.ariaSelected === "true";
  const panelOf = (tab) => document.getElementById(tab.getAttribute("aria-controls") ?? "");
  /** The row a panel sits in, where picking its tab scrolls to it instead of hiding the others. */
  const rowOf = (panel) => panel?.parentElement?.closest("[data-snap]");
  /** Scrolls `row` alone, never the chat around the page. */
  const bring = (row, el) => {
    const [a, b] = [row, el].map((each) => each.getBoundingClientRect());
    row.scrollTo({ left: row.scrollLeft + b.left - a.left - (a.width - b.width) / 2 });
  };
  const pick = (tab, scrolls = true) => {
    const list = listOf(tab);
    for (const each of tabsOf(list)) {
      const on = each === tab;
      each.ariaSelected = String(on);
      each.tabIndex = on ? 0 : -1;
      const panel = panelOf(each);
      const row = rowOf(panel);
      if (panel && !row) panel.hidden = !on;
      else if (row && on && scrolls) bring(row, panel);
    }
    if (list.scrollWidth > list.clientWidth) bring(list, tab);
  };
  /** The user's own pick: the page hears it as a change of the tab. */
  const choose = (tab, scrolls) => {
    if (picked(tab)) return;
    pick(tab, scrolls);
    tab.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const step = (event) => {
    const tab = event.target.closest?.("[role=tab]");
    if (!listOf(tab) || event.defaultPrevented) return;
    const all = tabsOf(listOf(tab));
    const at = all.indexOf(tab);
    const to = { ArrowLeft: at - 1, ArrowUp: at - 1, ArrowRight: at + 1, ArrowDown: at + 1, Home: 0, End: all.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = all.at(to % all.length);
    next.focus({ preventScroll: true });
    choose(next);
  };
  let rested = 0;
  /** A row the user scrolled picks the tab of the part it rests on. */
  const rest = ({ target: row }) => {
    if (!row.matches?.("[data-snap]")) return;
    clearTimeout(rested);
    rested = setTimeout(() => {
      const parts = [...document.querySelectorAll("[role=tab]")].filter((tab) => listOf(tab) && rowOf(panelOf(tab)) === row);
      if (!parts.length) return;
      const { left, width } = row.getBoundingClientRect();
      const far = (tab) => {
        const box = panelOf(tab).getBoundingClientRect();
        return Math.abs(box.left + box.width / 2 - left - width / 2);
      };
      const ends = row.scrollLeft < 2 ? parts[0] : row.scrollLeft + row.clientWidth > row.scrollWidth - 2 ? parts.at(-1) : null;
      choose(ends ?? parts.reduce((best, tab) => (far(tab) < far(best) ? tab : best)), false);
    }, 120);
  };

  /** What each gliding `draw` shows now, and the run that moves it. */
  const glides = new WeakMap();
  /** Calls `draw` with numbers on their way from what it last got to `to`: one number, or a list of them. */
  const glide = (draw, to) => {
    const was = glides.get(draw);
    const from = was?.now;
    const one = typeof to === "number";
    const run = { now: from };
    glides.set(draw, run);
    const put = (value) => {
      run.now = value;
      draw(value);
    };
    if (from === undefined || still.matches || looked || (!one && from.length !== to.length)) return put(to);
    const start = performance.now();
    const frame = (time) => {
      if (glides.get(draw) !== run) return;
      const past = clamp(0, (time - start) / GLIDE_MS, 1);
      if (past === 1) return put(to);
      const part = 1 - (1 - past) ** 3;
      const mid = (a, b) => a + (b - a) * part;
      put(one ? mid(from, to) : to.map((value, i) => mid(from[i], value)));
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  /** The words in each [data-ease], as the page or a glide last wrote them, and what writes them. */
  const eased = new WeakMap();
  const amount = (value) => Number(NUMBER.exec(value)?.[0].replaceAll(",", "") ?? NaN);
  /** A new number in a [data-ease] counts there from the old one; other words change at once. */
  const easeText = (el) => {
    const now = el.textContent;
    const old = eased.get(el);
    if (old?.words === now || el.childElementCount) return;
    const [from, to] = [amount(old?.words ?? ""), amount(now)];
    const words = { words: now };
    eased.set(el, words);
    if (Number.isNaN(from) || Number.isNaN(to) || old.words.replace(NUMBER, "") !== now.replace(NUMBER, "")) return;
    const [number] = NUMBER.exec(now);
    const digits = number.split(".")[1]?.length ?? 0;
    const draw = (value) => {
      if (eased.get(el) !== words) return;
      words.words = value === to ? now : now.replace(NUMBER, value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: number.includes(",") }));
      el.textContent = words.words;
    };
    glide(draw, from);
    glide(draw, to);
  };

  /** Round numbers from under `from` to over `to`, some `count` steps apart. */
  const ticksOf = (from, to, count) => {
    const rough = (to - from || Math.abs(to) || 1) / Math.max(1, count);
    const ten = 10 ** Math.floor(Math.log10(rough));
    const step = ten * [1, 2, 2.5, 5, 10].find((n) => n * ten > rough * 0.999);
    const first = Math.floor(from / step + 1e-9);
    const last = Math.max(first + 1, Math.ceil(to / step - 1e-9));
    return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)));
  };
  const escaped = (value) => Object.assign(document.createElement("p"), { textContent: value }).innerHTML;
  let fades = 0;
  /** One area alone fades out towards its foot; several, one on the other, stay even. */
  const fade = (svg) => {
    const [area, ...more] = svg.querySelectorAll(".area-1, .area-2, .area-3, .area-4");
    if (!area || more.length) return;
    const id = `brigadier-fade-${(fades += 1)}`;
    const colour = getComputedStyle(area).fill;
    svg.insertAdjacentHTML("afterbegin", `<defs><linearGradient id="${id}" x2="0" y2="1"><stop stop-color="${colour}" stop-opacity="0.32"/><stop offset="1" stop-color="${colour}" stop-opacity="0"/></linearGradient></defs>`);
    area.attributeStyleMap.set("fill", `url(#${id})`);
    area.attributeStyleMap.set("fill-opacity", 1);
  };
  /** A chart's scales, axes, size and tip; what is drawn between them is the page's own (guide-charts.txt). */
  const charts = [];
  const chart = (where, { x, y, height, left, right = 12, words = (value) => value.toLocaleString(), draw, tip: told, label }) => {
    let svg = typeof where === "string" ? document.querySelector(where) : where;
    if (!svg) throw new Error(`brigadier.chart: nothing in the page matches ${where}`);
    if (!(svg instanceof SVGSVGElement)) svg = svg.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
    const low = height ?? (Number(svg.getAttribute("height")) || 160);
    const top = 10;
    let at = null;
    let c = null;
    const render = () => {
      const width = svg.parentElement.clientWidth;
      // In a part that is hidden; drawn once it shows.
      if (!width) return;
      const high = root.hasAttribute("data-full") ? low * 2 : low;
      const bottom = high - 26;
      const names = typeof x === "function" ? x() : x;
      const values = [typeof y === "function" ? y() : y].flat(Infinity);
      const range = values[0]?.to === undefined ? { from: Math.min(0, ...values.filter(Number.isFinite)), to: Math.max(0, ...values.filter(Number.isFinite)) } : values[0];
      const rows = ticksOf(range.from, range.to, range.ticks ?? 5);
      /** Where bars and areas stand: 0, or the end of the axis nearest to it. */
      const zero = clamp(rows[0], 0, rows.at(-1));
      const from = left ?? Math.max(...rows.map((row) => String(words(row)).length)) * 7 + 12;
      const to = width - right;
      const scaled = names.every((name) => typeof name === "number");
      const [least, most] = scaled ? [Math.min(...names), Math.max(...names)] : [0, names.length];
      const along = (value) => from + ((value - least) / (most - least || 1)) * (to - from);
      const slot = (to - from) / names.length;
      const xOf = (i) => (scaled ? along(names[i]) : along(i + 0.5));
      const yOf = (value) => bottom - ((value - rows[0]) / (rows.at(-1) - rows[0])) * (bottom - top);
      const points = (list) => list.map((value, i) => (value == null ? null : `${xOf(i).toFixed(1)},${yOf(value).toFixed(1)}`));
      const line = (list) => points(list).map((point, i, all) => (point ? `${i && all[i - 1] ? "L" : "M"}${point}` : "")).join("");
      let bars = false;
      c = {
        width, height: high, left: from, right: to, top, bottom, slot, at,
        x: xOf, y: yOf, along, line,
        area(list, base = list.map(() => zero)) {
          const under = points(base);
          const runs = [[]];
          points(list).forEach((point, i) => (point && under[i] ? runs.at(-1).push([point, under[i]]) : runs.push([])));
          return runs.filter((run) => run.length).map((run) => `M${[...run.map(([point]) => point), ...run.map(([, low]) => low).reverse()].join("L")}Z`).join("");
        },
        bar(i, value, { from: start = zero, part = 0, parts = 1 } = {}) {
          bars = true;
          const room = Math.min(slot * 0.72, 56 * parts);
          const wide = room / parts - (parts > 1 ? 2 : 0);
          const x0 = xOf(i) - room / 2 + part * (room / parts) + (parts > 1 ? 1 : 0);
          const [y0, y1] = [yOf(start), yOf(value)];
          const round = Math.min(4, wide / 2, Math.abs(y0 - y1)) * Math.sign(y0 - y1);
          const turn = Math.abs(round);
          return `M${x0},${y0}V${y1 + round}q0,${-round} ${turn},${-round}H${x0 + wide - turn}q${turn},0 ${turn},${round}V${y0}Z`;
        },
        /** The point of one value, in a line's colour. */
        dot: (i, value, colour = 1) => `<circle class="dot fill-${colour}" cx="${xOf(i)}" cy="${yOf(value)}" r="4.5"/>`,
        /** Heights moved apart, so the names at them don't touch. */
        spread(list, gap = 16) {
          const out = [...list];
          const order = list.map((_, i) => i).sort((a, b) => list[a] - list[b]);
          order.forEach((i, n) => n && (out[i] = Math.max(out[i], out[order[n - 1]] + gap)));
          const over = Math.max(0, out[order.at(-1)] - bottom);
          return out.map((value) => value - over);
        },
      };
      const marks = [draw(c)].flat(Infinity).join("");
      const longest = Math.max(...names.map((name) => String(name).length)) * 6.8 + 12;
      const every = Math.ceil(longest / slot);
      const under = scaled
        ? ticksOf(least, most, Math.floor((to - from) / 90)).filter((tick) => tick >= least && tick <= most).map((tick) => [along(tick), tick.toLocaleString()])
        : names.map((name, i) => [xOf(i), name]).filter((_, i) => i % every === 0);
      const pointed = at === null ? "" : bars ? `<rect class="pointed" x="${xOf(at) - slot / 2}" y="${top}" width="${slot}" height="${bottom - top}"/>` : `<path class="pointer" d="M${xOf(at)},${top}V${bottom}"/>`;
      svg.setAttribute("width", width);
      svg.setAttribute("height", high);
      svg.innerHTML =
        rows.map((row) => `<path class="${row === zero ? "axis" : "rule"}" d="M${from},${yOf(row)}H${to}"/><text x="${from - 10}" y="${yOf(row) + 4}" text-anchor="end">${escaped(words(row))}</text>`).join("") +
        pointed + marks +
        under.map(([place, name]) => `<text x="${place}" y="${high - 6}" text-anchor="middle">${escaped(name)}</text>`).join("");
      fade(svg);
    };
    const point = (i) => {
      const next = i === null ? null : clamp(0, i, (typeof x === "function" ? x() : x).length - 1);
      if (next === at) return;
      at = next;
      render();
      const text = at === null ? null : told?.(at);
      if (!text) return hideTip();
      hideTip();
      tip.innerHTML = text;
      const box = svg.getBoundingClientRect();
      const place = box.left + c.x(at);
      showTip((width) => [place + 12 + width > root.clientWidth ? place - 12 - width : place + 12, box.top + top]);
    };
    const near = ({ clientX }) => {
      const place = clientX - svg.getBoundingClientRect().left;
      const all = (typeof x === "function" ? x() : x).map((_, i) => Math.abs(c.x(i) - place));
      point(all.indexOf(Math.min(...all)));
    };
    if (label) svg.setAttribute("aria-label", label);
    svg.setAttribute("role", "img");
    svg.classList.add("chart");
    if (told) {
      svg.setAttribute("tabindex", 0);
      svg.addEventListener("pointerdown", near);
      svg.addEventListener("pointermove", near);
      svg.addEventListener("pointerleave", ({ pointerType }) => pointerType === "mouse" && point(null));
      svg.addEventListener("blur", () => point(null));
      // A finger leaves by pressing elsewhere; heard first, so what is pressed can show its own tip.
      addEventListener("pointerdown", ({ target }) => svg.contains(target) || point(null), true);
      svg.addEventListener("keydown", (event) => {
        const last = (typeof x === "function" ? x() : x).length - 1;
        const to = { ArrowLeft: (at ?? last + 1) - 1, ArrowRight: (at ?? -1) + 1, Home: 0, End: last }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        point(to);
      });
    }
    render();
    charts.push(render);
    let was = svg.parentElement.clientWidth;
    new ResizeObserver(() => {
      if (was === svg.parentElement.clientWidth) return;
      was = svg.parentElement.clientWidth;
      render();
    }).observe(svg.parentElement);
    return { draw: render };
  };

  /** In the full view, the chosen one of a question's pictures is also shown large, beside them all (`.picked`). */
  const enlarge = () => {
    const on = root.hasAttribute("data-full") && !root.hasAttribute("data-narrow");
    for (const set of document.querySelectorAll('fieldset:has(> label.choice > img ~ input[type="radio"])')) {
      const large = set.querySelector(":scope > .picked");
      const picture = on && (set.querySelector(":scope > .choice:has(> :checked) > img") ?? set.querySelector(":scope > .choice > img"));
      if (!picture) large?.remove();
      else if (large?.src !== picture.src) {
        const next = Object.assign(picture.cloneNode(), { className: "picked", alt: "" });
        for (const name of ["id", "loading", "data-opens", "tabindex", "role"]) next.removeAttribute(name);
        next.attributeStyleMap.set("grid-row", `span ${set.querySelectorAll(":scope > .choice").length}`);
        if (large) large.replaceWith(next);
        else set.querySelector(":scope > .choice").before(next);
      }
    }
  };
  /** As many columns as fit; of those, the most that leave the last line full or nearly so. */
  const arrange = () => {
    enlarge();
    for (const el of document.querySelectorAll(".grid, .columns, fieldset:has(> .choice)")) {
      const count = [...el.children].filter((each) => each.localName !== "legend" && !each.matches(".error") && each.checkVisibility()).length;
      const { columnGap, width } = getComputedStyle(el);
      const [least, gap] = [(el.matches(".columns") ? 55 : el.matches(".grid:has(> .stat)") ? 34 : el.matches(".grid") ? 28 : 38) * 4, parseFloat(columnGap) || 0];
      const fit = Math.min(8, count, Math.floor((parseFloat(width) + gap) / (least + gap)));
      if (!(fit > 0)) continue;
      const hole = (columns) => (columns - (count % columns)) % columns;
      let best = fit;
      for (let columns = fit - 1; columns > 1 && columns >= fit / 2; columns -= 1) if (hole(columns) < hole(best)) best = columns;
      if (el.dataset.columns !== String(best)) el.dataset.columns = best;
    }
    // A row that holds about as many as show at once is filled by them.
    for (const row of document.querySelectorAll("[data-snap]")) {
      const [count, asked] = [row.children.length, Number(row.dataset.snap) || 1.2];
      const show = innerWidth < NARROW ? Math.min(asked, Math.max(1.15, asked / 2)) : asked;
      const fits = count <= Math.round(show) && count >= show / 2;
      if (fits !== (row.dataset.columns === String(count))) fits ? (row.dataset.columns = count) : delete row.dataset.columns;
    }
  };
  /** Makes the page's attributes work, also on parts a script builds later. */
  const wired = new WeakSet();
  /** Its agent still writes it (live.js): nothing in it is moved or read yet. */
  const whole = () => locked || !document.body.inert;
  const wire = () => {
    // A row several lines high: its parts stand in columns of that many.
    for (const row of document.querySelectorAll("[data-snap][data-rows]")) {
      const parts = [...row.children];
      if (wired.has(row) || !parts.length || !whole()) continue;
      wired.add(row);
      const lines = Math.max(1, Number(row.dataset.rows) || 1);
      for (let at = 0; at < parts.length; at += lines) {
        const column = document.createElement("div");
        column.className = "stack";
        column.append(...parts.slice(at, at + lines));
        row.append(column);
      }
    }
    [...document.querySelectorAll("[role=tablist]")].forEach((list, index) => {
      const all = tabsOf(list);
      if (!all.length || (wired.has(list) && all.some((tab) => picked(tab) && tab.tabIndex === 0))) return;
      wired.add(list);
      pick(all[tabs[index]] ?? all.find(picked) ?? all[0]);
      delete tabs[index];
    });
    for (const el of document.querySelectorAll("[data-tip]:not([tabindex])")) if (el.tabIndex < 0 && !el.closest("a, button, label")) el.tabIndex = 0;
    if (whole()) document.querySelectorAll("[data-ease]").forEach(easeText);
  };

  /** Where something is drawn: words, pictures, controls, and what has a ground of its own. */
  const inked = (edge) => {
    const found = [];
    const add = ({ left, right, top, bottom, width }) => width && found.push([Math.max(left, edge.left), Math.min(right, edge.right), top, bottom]);
    for (const el of document.body.querySelectorAll("*")) {
      if (!el.checkVisibility({ opacityProperty: true })) continue;
      const { backgroundColor } = getComputedStyle(el);
      if (el.matches("img, input, select, textarea, button, progress, hr, svg :not(g, defs, defs *)") || !backgroundColor.endsWith(", 0, 0, 0)")) add(el.getBoundingClientRect());
      for (const node of el.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const box of range.getClientRects()) add(box);
      }
    }
    return found;
  };
  /** The page's size and room, where they are not what a chat has room for. */
  const measure = (edge) => {
    const narrow = innerWidth < NARROW;
    const most = narrow && document.querySelector("form") ? MOST_FORM : MOST_HIGH[narrow ? 1 : 0];
    const high = Math.ceil(edge.height);
    if (high > most) console.error(`The page is ${high} px high and may be ${most} at the most. Put more side by side, make it denser, move more of the same behind tabs or into a sideways row, and give what is extra class="in-full"`);
    for (const el of document.body.querySelectorAll("*:not(textarea, select)")) {
      if (/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1 && el.checkVisibility()) console.error(`<${el.localName}> scrolls up and down inside the chat. Let it be as high as it is, and show less`);
    }
    // Pictures in rows, squeezed into another shape than their own.
    const squeezed = [...document.querySelectorAll("[data-snap][data-rows] img")].filter((el) => {
      const shape = (el.naturalWidth * el.clientHeight) / (el.naturalHeight * el.clientWidth);
      return getComputedStyle(el).objectFit === "contain" && (shape < 0.8 || shape > 1.25);
    });
    if (squeezed.length > 2) console.error(`${squeezed.length} pictures have empty bars beside them. Give the row the aspect-ratio most of its pictures have, with object-fit: cover`);
    const ink = inked(edge);
    const STEP = 6;
    let run = null;
    const tellRun = () => {
      if (run && run.to - run.from >= EMPTY_HIGH) console.error(`From ${run.from} to ${run.to} px down the page its ${run.side} ${Math.round(run.room * 100)}% is empty. Lay the parts there out over the whole width`);
      run = null;
    };
    for (let y = 0; y < edge.height; y += STEP) {
      const line = ink.filter(([, , top, bottom]) => top <= edge.top + y + STEP && bottom >= edge.top + y);
      // The room between two parts belongs to what is over it.
      if (!line.length) continue;
      const right = (edge.right - Math.max(...line.map((box) => box[1]))) / edge.width;
      const left = (Math.min(...line.map((box) => box[0])) - edge.left) / edge.width;
      const [side, room] = right >= left ? ["right", right] : ["left", left];
      if (room < EMPTY_WIDE || (run && run.side !== side)) tellRun();
      if (room >= EMPTY_WIDE) run = { side, from: run?.from ?? y, to: y + STEP, room: Math.min(room, run?.room ?? 1) };
    }
    tellRun();
  };
  /** What sticks out of the page or lies on other words, told where the app looks it over. */
  const lookOver = () => {
    const edge = document.body.getBoundingClientRect();
    const name = (el) => `<${el.localName}${el.id ? ` id="${el.id}"` : ""}${el.getAttribute("class") ? ` class="${el.getAttribute("class")}"` : ""}>${text(el) ? ` "${text(el).slice(0, 40)}"` : ""}`;
    const scrolled = (el) => {
      for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) if (getComputedStyle(up).overflowX !== "visible") return true;
      return false;
    };
    const out = [...document.body.querySelectorAll("*")].filter((el) => {
      const { left, right, width } = el.getBoundingClientRect();
      return width && el.checkVisibility({ opacityProperty: true }) && (right > edge.right + 1 || left < edge.left - 1) && !scrolled(el);
    });
    // The innermost says what to fix.
    for (const el of out.filter((each) => !out.some((other) => other !== each && each.contains(other))).slice(0, 5)) {
      const { left, right } = el.getBoundingClientRect();
      console.error(`${name(el)} goes ${Math.round(Math.max(right - edge.right, edge.left - left))} px past the page's edge`);
    }
    const labels = [...document.querySelectorAll("svg text")].slice(0, 200).map((el) => [el, el.getBoundingClientRect()]).filter(([, box]) => box.width);
    const hits = labels.flatMap(([a, one], i) => labels.slice(i + 1).filter(([, two]) => one.left + 1 < two.right && two.left + 1 < one.right && one.top + 3 < two.bottom && two.top + 3 < one.bottom).map(([b]) => `The words "${text(a)}" and "${text(b)}" lie on each other`));
    for (const hit of hits.slice(0, 5)) console.error(hit);
    if (root.hasAttribute("data-touch")) {
      const pressed = [...document.querySelectorAll("button, summary, select, textarea, input:not(.segmented *)")].filter((el) => el.checkVisibility()).map((el) => (tick(el) && el.closest("label")) || el).map((el) => [el, el.getBoundingClientRect()]);
      const small = pressed.filter(([, { width, height }]) => Math.min(width, height) < FINGER - 0.5);
      for (const [el, { width, height }] of small.slice(0, 5)) console.error(`${name(el)} is ${Math.round(width)} by ${Math.round(height)} px on a phone, too small to press: ${FINGER} by ${FINGER} at the least`);
      const apart = (one, two) => Math.max(one.left - two.right, two.left - one.right, one.top - two.bottom, two.top - one.bottom);
      const close = pressed.flatMap(([a, one], i) => pressed.slice(i + 1).filter(([b, two]) => apart(one, two) < APART - 0.5 && !(a.parentElement === b.parentElement && a.parentElement.matches(".segmented"))).map(([b, two]) => `${name(a)} and ${name(b)} are ${Math.max(0, Math.round(apart(one, two)))} px apart on a phone: leave ${APART} between them`));
      for (const each of close.slice(0, 5)) console.error(each);
    }
    if (!root.hasAttribute("data-full")) measure(edge);
  };

  /** The page as the app's full view shows it, or back in the chat. */
  const fill = (on) => {
    root.toggleAttribute("data-full", on);
    charts.forEach((draw) => draw());
    size();
  };
  let across = 0;
  const size = () => {
    root.toggleAttribute("data-narrow", innerWidth < NARROW);
    // Looked over narrow, it is a phone's.
    root.toggleAttribute("data-touch", coarse.matches || (looked && innerWidth < NARROW));
    // Out of view it has no height to tell, and before it settles only a wrong one.
    if (!document.body?.checkVisibility()) return;
    arrange();
    if (!settled) return;
    openable();
    // The app keeps a height for each width it shows the page at: a new width tells it again, also the same one.
    if (across !== innerWidth) delete sent.height;
    across = innerWidth;
    // With the room a sideways scrollbar takes.
    tell("height", { px: Math.ceil(document.body.getBoundingClientRect().height) + Math.max(0, innerHeight - root.clientHeight) });
  };

  /** Colours each slider's track up to its thumb. */
  const tracks = new WeakMap();
  const track = (el) => {
    const [least, most] = [Number(el.min || 0), Number(el.max || 100)];
    const at = clamp(0, (el.value - least) / (most - least || 1), 1);
    if (tracks.get(el) === at) return;
    tracks.set(el, at);
    // The thumb's middle goes from half of it inside the one end to half of it inside the other.
    el.attributeStyleMap.set("--at", `${at * 100}%`);
    el.attributeStyleMap.set("--inset", `${0.5 - at}`);
  };
  const sync = () => {
    waiting = 0;
    wire();
    document.querySelectorAll("input[type=range]").forEach(track);
    // A page the app has put out of view has nothing visible to read.
    if (!document.body.checkVisibility()) return;
    arrange();
    if (locked || !whole()) return;
    restore(controls());
    pressAgain();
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
    const now = JSON.stringify({ fields: { ...state, ...fields }, saved: brigadier.saved, tabs: [...document.querySelectorAll("[role=tablist]")].map((list) => tabsOf(list).findIndex(picked)), pressed: pressed.length ? pressed : presses().map((el) => el.ariaPressed) });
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
      tabs = Array.isArray(kept.tabs) ? kept.tabs : [];
      pressed = Array.isArray(kept.pressed) ? kept.pressed : [];
      loaded = true;
    } catch {
      // Not a state of ours: the page starts fresh.
    }
  };
  const paint = (next) => {
    if (!next) return;
    root.toggleAttribute("data-light", next.scheme === "light");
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
    glide,
    chart,
  };

  load(window.name);
  document.adoptedStyleSheets.push(theme);
  if (looked) root.toggleAttribute("data-full", location.hash === "#full");
  size();
  // Nothing in the page may leave it: Enter in a field is no Send.
  addEventListener("submit", (event) => event.preventDefault());
  addEventListener("input", ({ isTrusted, target }) => isTrusted && delete fields[target.name || target.id]);
  addEventListener("input", ({ target }) => target.type === "range" && track(target));
  addEventListener("click", view);
  addEventListener("keydown", (event) => (event.key === "Enter" || event.key === " ") && view(event));
  for (const type of ["input", "change", "click", "keyup"]) addEventListener(type, later);
  addEventListener("click", ({ target }) => {
    const tab = target.closest?.("[role=tab]");
    if (listOf(tab)) choose(tab);
    if (target.closest?.("table[data-sort] thead button")) sort(target.closest("th"));
    // A finger has no hover: a press shows the tip, the next one elsewhere takes it away.
    if (coarse.matches && !target.closest?.("svg.chart")) tipFor(target);
  });
  addEventListener("keydown", step);
  addEventListener("scroll", rest, true);
  addEventListener("pointerover", ({ pointerType, target }) => pointerType === "mouse" && (tipped || target.closest?.("[data-tip]")) && tipFor(target));
  addEventListener("pointerout", ({ relatedTarget }) => !relatedTarget && tipped && hideTip());
  addEventListener("focusin", ({ target }) => target.matches(":focus-visible") && tipFor(target));
  addEventListener("focusout", () => tipped && hideTip());
  addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const own = document.querySelector(":is(:modal, :popover-open:not(.tip))");
    hideTip();
    // Once the page has had it: the app may close the large view it shows this page in.
    setTimeout(() => event.defaultPrevented || own || post("escape"));
  });

  let start;
  const started = new Promise((done) => (start = done));
  const settle = () => {
    if (settled) return;
    settled = true;
    size();
  };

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
      start();
    } else if (data.type === "theme") paint(data.theme);
    else if (data.type === "full") fill(data.on === true);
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
    new MutationObserver(later).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden", "disabled", "class", "style", "open", "required", "data-tip"] });
    // Also as the app puts the page back in view: what it couldn't read there is read now.
    new ResizeObserver(() => {
      size();
      later();
    }).observe(document.body);
    // Counted from here on, so what the page starts with isn't.
    sync();
    post("ready");
    size();
    // Its height is told once, whole: its theme is on and the pictures at its start are drawn.
    const drawn = [...document.images].filter((each) => each.loading !== "lazy" && each.checkVisibility()).slice(0, 12).map((each) => each.decode().catch(() => undefined));
    void Promise.all([looked || started, ...drawn]).then(settle);
    setTimeout(settle, SETTLE_MS);
    if (!looked) return;
    root.toggleAttribute("data-looked", true);
    addEventListener("load", () => setTimeout(lookOver, 200));
  });
})();
