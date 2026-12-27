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
  const chart = (where, { x, y, height, left, right = 12, top: above = 10, words = (value) => value.toLocaleString(), across = (value) => value.toLocaleString(), draw, tip: told, label }) => {
    let svg = typeof where === "string" ? document.querySelector(where) : where;
    if (!svg) throw new Error(`brigadier.chart: nothing in the page matches ${where}`);
    if (!(svg instanceof SVGSVGElement)) svg = svg.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
    const low = height ?? (Number(svg.getAttribute("height")) || 160);
    let at = null;
    let c = null;
    const render = () => {
      const width = svg.parentElement?.clientWidth;
      // In a part that is hidden, drawn once it shows; or another kind of chart took its place.
      if (!width) return;
      const high = root.hasAttribute("data-full") ? low * 2 : low;
      const top = typeof above === "function" ? above() : above;
      const bottom = high - 26;
      const names = typeof x === "function" ? x() : x;
      const values = [typeof y === "function" ? y() : y].flat(Infinity);
      const range = values[0]?.to === undefined ? { from: Math.min(0, ...values.filter(Number.isFinite)), to: Math.max(0, ...values.filter(Number.isFinite)) } : values[0];
      const rows = ticksOf(range.from, range.to, range.ticks ?? 5);
      /** Where bars and areas stand: 0, or the end of the axis nearest to it. */
      const zero = clamp(rows[0], 0, rows.at(-1));
      const from = left ?? Math.max(...rows.map((row) => String(words(row)).length)) * 7 + 14;
      const to = width - (typeof right === "function" ? right(width) : right);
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
        bar(i, value, { from: start = zero, part = 0, parts = 1, flat = false } = {}) {
          bars = true;
          const room = Math.min(slot * 0.72, 56 * parts);
          const wide = room / parts - (parts > 1 ? 2 : 0);
          const x0 = xOf(i) - room / 2 + part * (room / parts) + (parts > 1 ? 1 : 0);
          const [y0, y1] = [yOf(start), yOf(value)];
          const round = flat ? 0 : Math.min(4, wide / 2, Math.abs(y0 - y1)) * Math.sign(y0 - y1);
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
      // Between whole numbers, such as years, there is nothing to name.
      const whole = names.every(Number.isInteger);
      const under = scaled
        ? ticksOf(least, most, Math.floor((to - from) / 90)).filter((tick) => tick >= least && tick <= most && (!whole || Number.isInteger(tick))).map((tick) => [along(tick), across(tick)])
        : names.map((name, i) => [xOf(i), name]).filter((_, i) => i % every === 0);
      const pointed = at === null ? "" : bars ? `<rect class="pointed" x="${xOf(at) - slot / 2}" y="${top}" width="${slot}" height="${bottom - top}"/>` : `<path class="pointer" d="M${xOf(at)},${top}V${bottom}"/>`;
      svg.setAttribute("width", width);
      svg.setAttribute("height", high);
      svg.innerHTML =
        rows.map((row) => `<path class="${row === zero ? "axis" : "rule"}" d="M${from},${yOf(row)}H${to}"/><text x="${from - 10}" y="${yOf(row) + 4}" text-anchor="end">${escaped(words(row))}</text>`).join("") +
        pointed + marks +
        under.map(([place, name]) => `<text x="${Math.min(place, width - String(name).length * 3.4)}" y="${high - 6}" text-anchor="middle">${escaped(name)}</text>`).join("");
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
      showTip((width) => [place + 12 + width > root.clientWidth ? place - 12 - width : place + 12, box.top + c.top]);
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
      if (was === svg.parentElement?.clientWidth) return;
      was = svg.parentElement?.clientWidth;
      render();
    }).observe(svg.parentElement);
    return { draw: render };
  };

  /** Ready charts: `data-chart` names the kind, the element's other attributes hold its numbers as plain words (guide.txt). */
  const WHOLE = ["stacked", "layers"];
  const LINES = ["line", "area", "layers"];
  const DAY = 864e5;
  const pieces = (value, by = value.includes(";") ? ";" : ",") => value.split(by).map((each) => each.trim()).filter(Boolean);
  /** The number in some words; none is a gap. */
  const read = (value) => {
    const digits = value.replace("−", "-").replace(/[^\d.-]/g, "");
    return digits ? Number(digits) : null;
  };
  const seriesOf = ({ x = "", y = "" }) => {
    const names = pieces(x);
    const series = pieces(y, ";").map((each) => {
      const at = each.lastIndexOf(":");
      return { name: each.slice(0, Math.max(0, at)).trim(), values: each.slice(at + 1).split(",").map(read) };
    });
    const wrong = series.find(({ values }) => values.length !== names.length || values.some(Number.isNaN));
    if (!series.length || wrong) throw new Error(`data-x has ${names.length} names and data-y ${wrong ? `${wrong.values.length} numbers${wrong.name && ` in "${wrong.name}"`}` : "no numbers"}. Write one number for each name, without commas inside a number`);
    return { names, series };
  };
  /** Writes a value as `pattern` shows it, such as "$0.00" or "0 ms"; on an axis only as exact as it must be. */
  const writer = (pattern = "") => {
    const [, before, , part = "", after] = /^([^0#]*)([0#,]*0)(?:\.(0+))?(.*)$/.exec(pattern) ?? ["", pattern, "", "", ""];
    const digits = pattern ? { minimumFractionDigits: part.length, maximumFractionDigits: part.length } : {};
    return (value, axis) => {
      if (value === null) return "–";
      const size = Math.abs(value);
      const short = axis && size >= 1e4 && !/^\s?[kKmMbB]/.test(after);
      return `${value < 0 ? "−" : ""}${before}${size.toLocaleString(undefined, short ? { notation: "compact", maximumFractionDigits: 2 } : axis ? {} : digits)}${after}`;
    };
  };
  const share = (value, more) => value.toLocaleString(undefined, { style: "percent", ...more });
  const keys = (list) => list.map(([look, name, value = ""]) => `<li><i class="bg-${look}"></i><span>${escaped(name)}</span>${value && ` <b>${escaped(value)}</b>`}</li>`).join("");
  /** Steps of one colour for the parts of a whole, the leading one first. */
  const steps = (count, lead) => Array.from({ length: count }, (_, i) => `1 part-${Math.min(5, lead < 0 || i > lead ? i + 1 : i === lead ? 1 : i + 2)}`);
  /** Writes `html` into `el`: into what is there where its shape is the same, so a new number glides. */
  const put = (el, html) => {
    const next = document.createElement("template");
    next.innerHTML = html;
    const [old, now] = [el, next.content].map((each) => [...each.querySelectorAll("*")]);
    if (old.length !== now.length || old.some((each, i) => each.localName !== now[i].localName)) el.replaceChildren(next.content);
    else {
      old.forEach((each, i) => {
        for (const { name, value } of now[i].attributes) if (each.getAttribute(name) !== value) each.setAttribute(name, value);
        if (!each.childElementCount && each.textContent !== now[i].textContent) each.textContent = now[i].textContent;
      });
    }
    for (const each of el.querySelectorAll("[data-lay]")) {
      for (const rule of each.dataset.lay.split(";")) each.attributeStyleMap.set(...rule.split("="));
    }
  };
  /** A path through all points that never swings past them; a gap ends it. */
  const curve = (points) => {
    const runs = [[]];
    for (const point of points) point ? runs.at(-1).push(point) : runs.push([]);
    return runs.filter((run) => run.length).map((run) => {
      const slope = run.slice(1).map(([x, y], i) => (y - run[i][1]) / (x - run[i][0]));
      const lean = run.map((_, i) => {
        const [a, b] = [slope[i - 1] ?? slope[i] ?? 0, slope[i] ?? slope[i - 1] ?? 0];
        return a * b > 0 ? (2 * a * b) / (a + b) : 0;
      });
      return run.map(([x, y], i) => {
        if (!i) return `M${x},${y}`;
        const [fromX, fromY] = run[i - 1];
        const third = (x - fromX) / 3;
        return `C${fromX + third},${fromY + lean[i - 1] * third} ${x - third},${y - lean[i] * third} ${x},${y}`;
      }).join("");
    });
  };

  /** Lines, an area, layers, bars and stacked bars, on the scales of `chart`. */
  const plot = (el) => {
    let now;
    let shown;
    let made;
    const legend = Object.assign(document.createElement("ul"), { className: "legend" });
    const isWhole = () => WHOLE.includes(now.kind);
    const atEnds = (width) => LINES.includes(now.kind) && now.series.length > 1 && width >= NARROW;
    /** Each series on the ones under it. */
    const piled = (lists) => lists.map((_, n) => lists[0].map((_, i) => lists.slice(0, n + 1).reduce((sum, list) => sum + (list[i] ?? 0), 0)));
    const solid = (look, d) => `<path class="under" d="${d}"/><path class="fill-${look}" d="${d}"/>`;
    const lines = (c) => {
      const { kind, series, looks, lead } = now;
      const [first, last] = [c.left, c.right];
      const layers = kind === "layers" && piled(shown);
      const place = (list) => list.map((value, i) => (value === null ? null : [c.x(i), c.y(value)]));
      const under = (list, base) => {
        const [tops, feet] = [place(list), place(base).map((point, i) => (list[i] === null ? null : point))];
        const back = curve(feet.reverse()).reverse();
        return curve(tops).map((path, i) => `${path}L${back[i].slice(1)}Z`).join("");
      };
      const ends = (layers || shown).map((list) => list.findLastIndex((value) => value !== null));
      const order = series.map((_, n) => n).sort((a, b) => (a === lead) - (b === lead));
      const path = order.map((n) => {
        if (layers) return solid(looks[n], under(layers[n], layers[n - 1] ?? layers[0].map(() => 0)));
        const list = shown[n];
        const ground = kind === "area" && n === Math.max(0, lead) ? `<path class="area-1" d="${under(list, list.map(() => 0))}"/>` : "";
        return `${ground}<path class="line-${looks[n]}" d="${curve(place(list)).join("")}"/>`;
      });
      const dots = layers ? [] : order.flatMap((n) => [...new Set([ends[n], c.at ?? ends[n]])].filter((i) => (shown[n][i] ?? null) !== null).map((i) => c.dot(i, shown[n][i], looks[n])));
      const middle = (n) => (layers ? (layers[n].at(-1) + (layers[n - 1]?.at(-1) ?? 0)) / 2 : shown[n][ends[n]]);
      const names = atEnds(c.width) ? c.spread(series.map((_, n) => c.y(middle(n)))).map((y, n) => `<text x="${last === first ? last : c.x(ends[n]) + 10}" y="${y + 4}"${n === Math.max(0, lead) ? ' class="strong"' : ""}>${escaped(series[n].name)}</text>`) : [];
      return [path, dots, names];
    };
    const bars = (c) => {
      const { kind, names, series, looks, lead, words } = now;
      if (kind === "stacked") {
        const tops = piled(shown);
        return tops.map((list, n) => list.map((value, i) => shown[n][i] && solid(looks[n], c.bar(i, value, { from: value - shown[n][i], flat: shown.slice(n + 1).some((more) => more[i]) }))));
      }
      return shown.map((list, n) => list.map((value, i) => {
        if (value === null) return "";
        const leads = series.length === 1 && names[i] === el.dataset.lead;
        const look = series.length > 1 || lead !== -1 || !names.includes(el.dataset.lead) ? looks[n] : leads ? 1 : "rest";
        return `${solid(look, c.bar(i, value, { part: n, parts: series.length }))}${leads ? `<text class="strong" x="${c.x(i)}" y="${c.y(value) - 6}" text-anchor="middle">${escaped(words(now.series[n].values[i]))}</text>` : ""}`;
      }));
    };
    const draw = (c) => {
      const inLegend = now.series.length < 2 || atEnds(c.width);
      if (legend.hidden !== inLegend) legend.hidden = inLegend;
      const marks = now.marks.map(([name, said], n) => {
        const at = now.names.indexOf(name);
        if (at < 0) throw new Error(`data-mark names "${name}", which is not in data-x`);
        const [x, y] = [c.x(at), 8 + n * 16];
        const left = x + said.length * 6.6 > c.width;
        return `<path class="mark" d="M${x},${y - 6}V${c.bottom}"/><text x="${x + (left ? -6 : 6)}" y="${y + 4}"${left ? ' text-anchor="end"' : ""}>${escaped(said)}</text>`;
      });
      return `${marks.join("")}<g class="drawn">${(LINES.includes(now.kind) ? lines(c) : bars(c)).flat(Infinity).join("")}</g>`;
    };
    const show = (flat) => {
      const { length } = now.names;
      shown = now.series.map(({ values }, n) => values.map((value, i) => (value === null ? null : flat[n * length + i])));
      made?.draw();
    };
    const range = () => {
      const all = isWhole() ? piled(now.series.map(({ values }) => values)).at(-1) : now.series.flatMap(({ values }) => values).filter((value) => value !== null);
      const [least, most] = [Math.min(...all), Math.max(...all)];
      // A line may start over 0 where from 0 it would lie flat; what is filled may not.
      const [from, to] = [now.kind === "line" && least > most * 0.6 ? least : Math.min(0, least), Math.max(0, most)];
      // Smaller steps where three large ones would leave much of the height empty.
      return { from, to, ticks: (to - from) / (ticksOf(from, to, 3).at(-1) - from) < 0.72 ? 5 : 3 };
    };
    return () => {
      const { kind, names, series } = { kind: el.dataset.chart, ...seriesOf(el.dataset) };
      const lead = series.findIndex(({ name }) => name && name === el.dataset.lead);
      const looks = WHOLE.includes(kind) ? steps(series.length, lead) : series.map((_, i) => (lead < 0 ? (i < 4 ? i + 1 : "rest") : i === lead ? 1 : "rest"));
      const numbers = LINES.includes(kind) && names.every((name) => /^-?\d+(\.\d+)?$/.test(name));
      const marks = pieces(el.dataset.mark ?? "", ";").map((each) => [each.slice(0, each.indexOf(":")).trim(), each.slice(each.indexOf(":") + 1).trim()]);
      const across = el.dataset.xFormat ? writer(el.dataset.xFormat) : (value) => value.toLocaleString(undefined, { useGrouping: Math.abs(value) >= 1e4 });
      now = { kind, names, series, lead, looks, marks, places: numbers ? names.map(Number) : names, across, words: writer(el.dataset.format) };
      put(legend, keys(series.map(({ name }, n) => [looks[n], name])));
      glide(show, series.flatMap(({ values }) => values.map((value) => value ?? 0)));
      if (made) return;
      el.replaceChildren(legend, document.createElementNS("http://www.w3.org/2000/svg", "svg"));
      made = chart(el.lastChild, {
        x: () => now.places,
        y: range,
        words: (value) => now.words(value, true),
        across: (value) => now.across(value),
        height: 180,
        top: () => (now.marks.length ? 10 + now.marks.length * 16 : kind === "bars" && el.dataset.lead ? 22 : 10),
        right: (width) => (atEnds(width) ? Math.max(...now.series.map(({ name }) => name.length)) * 7 + 14 : 12),
        label: el.getAttribute("aria-label"),
        draw,
        tip(i) {
          const rows = now.series.map(({ name, values }, n) => [now.looks[n], name, now.words(values[i])]);
          const sum = isWhole() ? ` <b>${escaped(now.words(now.series.reduce((all, { values }) => all + (values[i] ?? 0), 0)))}</b>` : "";
          return `<b>${escaped(typeof now.places[i] === "number" ? now.across(now.places[i]) : now.names[i])}</b>${sum}<ul class="legend">${keys(rows)}</ul>`;
        },
      });
    };
  };

  /** A bar for each name; a second series is what it was before. */
  const rows = (el) => () => {
    const { names, series: [now, before] } = seriesOf(el.dataset);
    const words = writer(el.dataset.format);
    const lead = names.indexOf(el.dataset.lead);
    const most = Math.max(...now.values, ...(before?.values ?? []), Number.MIN_VALUE);
    const wide = (value) => `width=${(Math.max(0, value) / most) * 100}%`;
    const legend = before?.name && now.name ? `<ul class="legend">${keys([["1 part-3", before.name], ["1", `${before.name} → ${now.name}`]])}</ul>` : "";
    put(el, legend + names.map((name, i) => {
      const [value, was] = [now.values[i], before?.values[i] ?? null];
      // Where the new one isn't known, the bar shows the old one, unchanged.
      const to = value ?? was ?? 0;
      const on = i === lead ? "lead" : "";
      const bar = before
        ? `<i class="bg-1 part-3" data-ease data-lay="${wide(Math.min(to, was ?? 0))}"></i><i class="${to < was ? "gone" : "bg-1"}" data-ease data-lay="${wide(Math.abs(to - (was ?? 0)))}"></i>`
        : `<i class="bg-1${lead < 0 || on ? "" : " part-3"}" data-ease data-lay="${wide(to)}"></i>`;
      const change = was && value !== null ? share(value / was - 1, { signDisplay: "exceptZero", maximumFractionDigits: 0 }) : "";
      return `<div><span class="${on}">${escaped(name)}</span><div class="bar">${bar}</div><b data-ease>${escaped(words(value))}</b>${before ? `<small class="${on}">${change}</small>` : ""}</div>`;
    }).join(""));
  };

  /** The parts of one sum. */
  const donut = (el) => () => {
    const { names, series: [{ values }] } = seriesOf(el.dataset);
    const words = writer(el.dataset.format);
    const sum = values.reduce((all, value) => all + value, 0);
    const part = (value) => value / (sum || 1);
    const looks = steps(names.length, names.indexOf(el.dataset.lead));
    let from = 0;
    const slices = values.map((value, i) => {
      const long = part(value) * 100;
      const slice = `<circle class="slice part-${looks[i].at(-1)}" data-ease cx="50" cy="50" r="42" pathLength="100" stroke-dasharray="${Math.max(0, long - 0.7)} 100" stroke-dashoffset="${-from}"/>`;
      from += long;
      return slice;
    });
    const list = names.map((name, i) => `<li><i class="bg-${looks[i]}"></i><span class="${name === el.dataset.lead ? "lead" : ""}">${escaped(name)}</span><b data-ease>${escaped(words(values[i]))}</b><small>${values[i] === null ? "" : share(part(values[i]))}</small></li>`);
    put(el, `<div><svg viewBox="0 0 100 100" aria-hidden="true"><g transform="rotate(-90 50 50)">${slices.join("")}</g></svg><b data-ease>${escaped(words(sum))}</b></div><ul>${list.join("")}</ul>`);
  };

  /** Things that overlap in time, each on its lane, on one scale of days. */
  const plan = (el) => () => {
    const day = (value) => Date.parse(`${value}T00:00Z`) / DAY;
    const items = pieces(el.dataset.items ?? "", ";").map((each) => {
      const [, name, start, end = start, more = ""] = /^(.+?):\s*(\d{4}-\d\d-\d\d)(?:\s*(?:to|–|-)\s*(\d{4}-\d\d-\d\d))?\s*(?:,\s*(.*))?$/.exec(each) ?? [];
      if (!name || !(day(end) >= day(start))) throw new Error(`data-items can't be read at "${each}". Write "Name: 2026-01-12 to 2026-01-23", then ", lead", ", late" or ", done" and a note if you want`);
      const said = more.split(/,\s*/);
      const flags = said.filter((word) => ["lead", "late", "done"].includes(word));
      return { name, start: day(start), end: day(end) + 1, flags, note: said.filter((word) => !flags.includes(word)).join(", ") };
    });
    if (!items.length) throw new Error("data-items is empty");
    const narrow = innerWidth < NARROW;
    const today = el.dataset.today ? day(el.dataset.today) : null;
    const to = Math.max(...items.map(({ end }) => end), (today ?? 0) + 1);
    let from = Math.min(...items.map(({ start }) => start), today ?? Infinity);
    const step = [1, 2, 7, 14, 28, 91, 182, 364].find((days) => (to - from) / days <= (narrow ? 4 : 8)) ?? 364;
    // Weeks start on a Monday, as day 4 since 1970 did.
    if (step >= 7) from -= (((from - 4) % 7) + 7) % 7;
    const at = (value) => ((value - from) / (to - from)) * 100;
    const format = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
    const dates = ({ start, end }) => (end - start > 1 ? format.formatRange(start * DAY, (end - 1) * DAY) : format.format(start * DAY));
    const write = (width) => {
      /** Percent that so many letters take. */
      const room = (words) => ((words.length * 6.4 + 18) / width) * 100;
      const now = today === null ? null : new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(0, "day").replace(/^./, (letter) => letter.toUpperCase());
      const nowAt = now && Math.min(at(today), 100 - room(now) + (18 / width) * 100);
      const heads = Array.from({ length: Math.ceil((to - from) / step) }, (_, i) => from + i * step)
        .map((value) => [at(value), format.format(value * DAY)])
        .filter(([place, words]) => place + room(words) <= 104 && !(now && place < nowAt + room(now) && nowAt < place + room(words)))
        .map(([place, words]) => `<small data-lay="--start=${place}%">${escaped(words)}</small>`);
      if (now) heads.push(`<small class="now" data-lay="--start=${nowAt}%">${escaped(now)}</small>`);
      const lanes = items.map((item) => {
        const [start, end, words] = [at(item.start), at(item.end), dates(item)];
        const one = item.end - item.start === 1;
        const place = end + room(words) <= 101 ? "" : start >= room(words) ? "ahead" : "inside";
        const line = today === null ? "" : `<u data-lay="--start=${at(today)}%"></u>`;
        return `<div class="${[...item.flags, one ? "day" : "", place].join(" ")}"><span class="${item.flags.includes("lead") ? "lead" : ""}"><span>${escaped(item.name)}</span>${item.note && `<small>${escaped(item.note)}</small>`}</span><div data-lay="--step=${(step / (to - from)) * 100}%">${line}<i data-ease data-lay="--start=${one ? Math.min(start, 100 - 1200 / width) : start}%;--rest=${100 - end}%"></i><time data-lay="--end=${end}%;--before=${100 - start}%;--start=${start}%">${escaped(words)}</time></div></div>`;
      });
      put(el, `<div><span></span><div>${heads.join("")}</div></div>${lanes.join("")}`);
    };
    write(el.clientWidth || 600);
    // The names' column is as wide as it needs: the scale has the rest.
    write(el.firstChild.lastChild.clientWidth || 600);
  };

  const KINDS = { line: plot, area: plot, layers: plot, bars: plot, stacked: plot, rows, donut, plan };
  /** What each ready chart shows, and what draws it. */
  const ready = new WeakMap();
  const charted = () => {
    for (const el of document.querySelectorAll("[data-chart]")) {
      const make = KINDS[el.dataset.chart];
      const key = JSON.stringify([{ ...el.dataset }, make === plan && el.clientWidth]);
      const was = ready.get(el);
      if (was?.key === key && (was.failed || el.childElementCount)) continue;
      const next = was?.make === make && el.childElementCount ? { ...was, key } : { key, make };
      ready.set(el, next);
      try {
        if (!make) throw new Error(`there is no such kind: use ${Object.keys(KINDS).join(", ")}`);
        const first = !next.set;
        next.set ??= make(el);
        next.set();
        if (first) enter(el);
      } catch (error) {
        next.failed = true;
        console.error(`data-chart="${el.dataset.chart}": ${error.message}`);
      }
    }
  };
  /** A chart's marks come in once, from its start. */
  const enter = (el) => {
    if (looked || still.matches) return;
    for (const each of el.querySelectorAll(".drawn, i, .slice")) {
      const frames = each.matches(".slice") ? { opacity: [0, getComputedStyle(each).opacity] } : { clipPath: ["inset(-20% 100% -20% -20%)", "inset(-20%)"] };
      each.animate(frames, { duration: 420, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    }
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
      const [least, gap] = [(el.matches(".grid:has(> .stat), .columns:has(> .stat):not(:has(> :not(.stat)))") ? 34 : el.matches(".columns") ? 55 : el.matches(".grid") ? 28 : 38) * 4, parseFloat(columnGap) || 0];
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
    charted();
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
      // A finger's slider is wider than what shows of it.
      return width && !el.matches("[type=range]") && el.checkVisibility({ opacityProperty: true }) && (right > edge.right + 1 || left < edge.left - 1) && !scrolled(el);
    });
    // The innermost says what to fix.
    for (const el of out.filter((each) => !out.some((other) => other !== each && each.contains(other))).slice(0, 5)) {
      const { left, right } = el.getBoundingClientRect();
      console.error(`${name(el)} goes ${Math.round(Math.max(right - edge.right, edge.left - left))} px past the page's edge`);
    }
    const labels = [...document.querySelectorAll("svg text")].slice(0, 200).map((el) => [el, el.getBoundingClientRect()]).filter(([, box]) => box.width);
    const hits = labels.flatMap(([a, one], i) => labels.slice(i + 1).filter(([, two]) => one.left + 1 < two.right && two.left + 1 < one.right && one.top + 3 < two.bottom && two.top + 3 < one.bottom).map(([b]) => `The words "${text(a)}" and "${text(b)}" lie on each other`));
    for (const hit of hits.slice(0, 5)) console.error(hit);
    for (const el of document.querySelectorAll("[data-icon]")) if (!getComputedStyle(el).getPropertyValue("--icon")) console.error(`There is no icon "${el.dataset.icon}"`);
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
    new MutationObserver(() => {
      // Before the next paint, so a chart never shows empty.
      charted();
      later();
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden", "disabled", "class", "style", "open", "required", "data-tip", "data-chart", "data-x", "data-y", "data-format", "data-x-format", "data-lead", "data-mark", "data-items", "data-today"] });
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
