// The browser tool's hand in a Browser tab's page (see `browser_agent.rs`): one call reads the
// page or acts on one of its controls, and returns what came of it. It runs fresh for each call,
// keeping nothing in the page but each control's ref, so a page can't stand in for it between
// calls.
//
// Ops: { kind: "read", max } -> { url, title, text, at, scrolled }: the whole page's text, the line at the middle of the
//        screen, and whether the page or the panel there is scrolled. With `target`, only that control and what it holds, whole.
//        (a control with no role reads as "clickable", "canvas", "draggable" or "scroll panel"; `handled`: where the page's own click handlers are, from the shell)
//      { kind: "click", target, declared, approved } -> { done } | { ask, url } | { error }
//        (`target` may be a place on the picture { kind: "pictured" } went before, "300,200"; `drag`: it is one end of a drag)
//      { kind: "type", target, text, submit, declared, approved } -> the same (`options`: a list's, all of them, for `text`)
//      { kind: "scroll", target, way } -> { point, scroll, sideways } | { done } | { error }
//      { kind: "upload", target, count, declared, approved } -> { done, label } | { ask, url } | { error }, then { kind: "fileField", target, label, event }
// A password field, seen by its type, its autocomplete, its computed text security or its names, shows only as a line
// with no ref and nothing goes into it, yes or no, unless `allowPassword` (Auto and Full): then it has a ref and takes
// typing, and its value never shows. An action that pays, sends or signs in
// (declared by the agent), a click on a button or link named or showing Buy, Pay, Send, Delete and the like, or Enter in a field whose form's button is one, or one that enters or submits a card or a one-time code or submits a password (seen here), or any at Ask (`always`),
// returns `ask` and does nothing unless the user said yes to it on this page (`approved`: the address the yes was given at, which the app
// passes only while the tab is still on the page it was given on; `approvedFor`: what the control asked for then, none for any).
//
// With `trusted: true` (the Electron shell, in an isolated world) a click or typing isn't done here:
// it answers { point: { x, y } } for the shell to do with real input, or an error if something covers
// the control. { kind: "place", ...the click's or typing's own, typing } answers where the control is now, without scrolling, or an
// error or `ask` as the click or typing would (with `drag`, also its `what` and `url`), and for typing refuses a field that lost the focus. With `isolated: true` it runs in a world of its own: refs are kept there, not
// in the page's DOM, where the page could see or forge them. { kind: "void" } forgets them.
// { kind: "quiet", ms, most } and { kind: "scrolled", most } answer once the page is still; { kind: "area", target } where a picture of a
// control, or of the whole page without one, lies.
// { kind: "sweep" } answers every password field's place and value, for the shell's own use: it never reaches an agent.
// `waits: true` (a click, typing, hover, or press with a target, the first look and place) answers { error, waits, modals, page } instead
// where waiting may change it, with nothing done: `waits` is what for, `modals` the dialogs over the page, `page` the document. With
// `still: true` it does nothing at all: a promise of such a refusal, any other, or { still: true, modals, page } where a click or a hover's
// control isn't moving over two frames, and typing's or a press's may go on, with the dialogs there were `before`. With `page` it answers only in that document.
// `shownUrl`: an address as an agent sees it, from the shell.
// In a frame (browserAgentFrames.ts) the same ops, with `frame`, its name, which its refs start with (f1e2), and `address`, what it is
// judged by where its own says nothing. `mark` has a read tell each frame's place in it, for what that holds; `elsewhere` is the private
// kind filled in another of the page's frames. { kind: "frameBox" | "frameAt" | "frameFocused", element } answers for a frame's element in
// the page around it, and { kind: "filled" } the private kind filled in this one.
(op, shownUrl = (url) => url) => {
  const REF = "data-brigadier-ref";
  const NEXT = "data-brigadier-next-ref";
  const clean = (text) => (text || "").replace(/\s+/g, " ").trim();
  const cut = (text, most = 80) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
  const quoted = (text, most) => JSON.stringify(cut(clean(text), most));

  const boxed = (element) => {
    if (element.checkVisibility) return element.checkVisibility({ visibilityProperty: true });
    const rect = element.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  };
  // A display: contents wrapper has no box of its own: what it holds shows or not by itself.
  const shown = (element) => boxed(element) || getComputedStyle(element).display === "contents";

  const INPUT_ROLES = {
    button: "button", submit: "button", reset: "button", image: "button",
    checkbox: "checkbox", radio: "radio", range: "slider", file: "button", color: "button",
  };
  const ROLES = new Set([
    "button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox",
    "menuitemradio", "option", "combobox", "textbox", "searchbox", "slider", "spinbutton",
    "treeitem",
  ]);

  /** The control's role, or null for anything that isn't one. */
  const roleOf = (element) => {
    const role = (element.getAttribute("role") || "").split(" ")[0];
    if (ROLES.has(role)) return role;
    switch (element.localName) {
      case "a": return element.hasAttribute("href") ? "link" : null;
      case "button": case "summary": return "button";
      case "select": return "combobox";
      case "textarea": return "textbox";
      case "iframe": case "frame": return "frame";
      case "input": {
        if (element.type === "hidden") return null;
        return INPUT_ROLES[element.type] || "textbox";
      }
      default:
        // An editor's frame may make its whole page editable, <html> too.
        return element.isContentEditable && (element === document.body || !element.parentElement?.isContentEditable) ? "textbox" : null;
    }
  };

  const pointer = (element) => element && getComputedStyle(element).cursor === "pointer";
  const around = (element) => element.parentElement || element.getRootNode().host || null;
  /**
   * A control with no role of its own, as a card that opens a page: it takes the hand cursor, not from what holds it, or
   * has a click handler the page set on it. The page's handlers are out of this world's sight, so the shell looks for
   * them in the page's and hands over where they are (`op.handled`, places in document order), kept until it does again.
   */
  if (op.handled) {
    const all = document.getElementsByTagName("*");
    window.__brigadierHandled = new WeakSet(op.handled.map((at) => all[at]).filter(Boolean));
  }
  const handled = () => (window.__brigadierHandled ??= new WeakSet());
  const isClickable = (element) => {
    if (roleOf(element) || element === document.body || element === document.documentElement) return false;
    // A label's click is its control's, which has a ref.
    if (element.localName === "label" && element.control) return false;
    return element.hasAttribute("onclick") || handled().has(element) || (pointer(element) && !pointer(around(element)));
  };
  /** The role a control answers to: its own, or that it can only be clicked. */
  const controlOf = (element) => roleOf(element) || (isClickable(element) ? "clickable" : null);

  const labelled = (element) => {
    const ids = (element.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
    return ids.map((id) => element.getRootNode().getElementById?.(id)?.textContent || "").join(" ");
  };

  /** Visible text of `element`, expanding open `<slot>` projections (Web Components). */
  const deepText = (node) => {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) return node.textContent || "";
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    if (node.localName === "slot") return node.assignedNodes({ flatten: true }).map(deepText).join(" ");
    if (node.shadowRoot) return [...node.shadowRoot.childNodes].map(deepText).join(" ");
    if (node.querySelector?.("slot")) return [...node.childNodes].map(deepText).join(" ");
    return node.innerText || node.textContent || "";
  };

  /** The words beside a field with no name of its own: right before it, or after a checkbox or radio; none past another control. */
  const nearby = (element) => {
    if (!["input", "select", "textarea"].includes(element.localName)) return "";
    const next = ["checkbox", "radio"].includes(element.type) ? "nextSibling" : "previousSibling";
    const CONTROL = "a[href], button, input, select, textarea, iframe";
    for (let at = element, up = 0; at && up < 3; at = at.parentElement, up++) {
      if (at === document.body || at.localName === "form") return "";
      for (let side = at[next]; side; side = side[next]) {
        if (side.nodeType === Node.ELEMENT_NODE && (side.matches(CONTROL) || side.querySelector(CONTROL))) return "";
        const text = side.nodeType === Node.COMMENT_NODE || SKIP.has(side.localName) ? "" : clean(side.textContent);
        if (text) return text.length > MOST_WORDS ? "" : text;
      }
    }
    return "";
  };

  /** The control's name, as a screen reader would say it. */
  const nameOf = (element) => {
    const candidates = [
      element.getAttribute("aria-label"),
      labelled(element),
      element.labels?.[0]?.innerText,
      element.localName === "input" && ["button", "submit", "reset"].includes(element.type) ? element.value : "",
      element.localName === "iframe" ? element.title : "",
      ["textarea", "input", "select"].includes(element.localName) || element.isContentEditable ? "" : (element.querySelector?.("slot") || element.shadowRoot ? deepText(element) : element.innerText),
      element.getAttribute("placeholder"),
      element.getAttribute("alt"),
      element.querySelector?.("img[alt]")?.getAttribute("alt"),
      element.getAttribute("title"),
    ];
    for (const candidate of candidates) {
      const name = clean(candidate);
      if (name) return name;
    }
    return nearby(element);
  };

  /** Which ways a panel with scroll bars of its own has more than it shows. */
  const moreIn = (element) => {
    if (element === document.body || element === document.documentElement) return [];
    const [down, right] = [element.scrollHeight - element.clientHeight, element.scrollWidth - element.clientWidth];
    // An element drawn in a line of text has no size of its own to scroll.
    if ((down < 5 && right < 5) || !element.clientHeight) return [];
    const { scrollTop, scrollLeft } = element;
    const style = getComputedStyle(element);
    const scrolls = (overflow) => overflow === "auto" || overflow === "scroll";
    const ways = [];
    if (down >= 5 && scrolls(style.overflowY)) ways.push(scrollTop > 1 && "above", scrollTop < down - 1 && "below");
    // A long line of code scrolls sideways, and is read whole.
    if (right >= 5 && scrolls(style.overflowX) && element.localName !== "pre") ways.push(scrollLeft > 1 && "left", scrollLeft < right - 1 && "right");
    return ways.filter(Boolean);
  };

  /** What a read calls a control: its role, or what else can be done with it. The guards ask `controlOf`, which knows only clicks. */
  const wordOf = (element) => {
    if (element.localName === "input" && element.type === "file") return "file input";
    const role = roleOf(element);
    if (role) return role;
    if (element.localName === "canvas") return "canvas";
    if (isClickable(element)) return "clickable";
    if (element.getAttribute("draggable") === "true") return "draggable";
    return moreIn(element).length ? "scroll panel" : null;
  };
  /** A control as a read names it. What a panel or canvas holds isn't its name. */
  const saidOf = (element, most) => {
    const word = wordOf(element);
    const name = word === "canvas" || word === "scroll panel"
      ? element.getAttribute("aria-label") || labelled(element) || element.getAttribute("title") : nameOf(element);
    return `${word || element.localName} ${quoted(name, most)}`;
  };

  /** Fields that were password fields once, in this world: a "show password" toggle changes nothing. */
  const wasPassword = () => (window.__brigadierPasswordFields ??= new WeakSet());

  /** What kind of private thing a field takes: a password, a card or a one-time code. */
  const fieldKind = (element) => {
    if (!element?.getAttribute) return null;
    const editable = element.isContentEditable;
    const field = ["input", "textarea"].includes(element.localName);
    if (!field && !editable) return null;
    if (op.isolated && wasPassword().has(element)) return "credentials";
    const auto = (element.getAttribute("autocomplete") || "").toLowerCase();
    const own = [element.name, element.id, element.getAttribute("aria-label"), element.placeholder, element.labels?.[0]?.innerText]
      .join(" ").toLowerCase();
    // The words beside it count only where they are its name: a heading or an error over a named field isn't about it.
    const near = ["checkbox", "radio"].includes(element.type) ? "" : nearby(element).toLowerCase();
    const beside = near && nameOf(element).toLowerCase() === near ? near : "";
    const hint = `${own} ${beside}`;
    const password = () => {
      if (op.isolated) wasPassword().add(element);
      return "credentials";
    };
    if (element.type === "password" || /\b(current|new)-password\b/.test(auto)) return password();
    // A text field disguised as a password field.
    if ((getComputedStyle(element).webkitTextSecurity || "none") !== "none") return password();
    if (!field) return null;
    // `cardBox` (cardBox.ts) comes around this script, from the shell.
    if (/\bcc-(number|csc|exp|exp-month|exp-year)\b/.test(auto) || cardBox.secret(element) ||
        /card.?number|\bcc.?num|\bcvc\b|\bcvv\b|\bcsc\b|security code|expiry|expiration/.test(hint)) return "card";
    if (/\bone-time-code\b/.test(auto) ||
        /\botp\b|one.?time|verification code|2fa|two.?factor|auth(entication)? code/.test(hint)) return "oneTimeCode";
    // Beside it, only a label as "Password:": a saved password must never go in the name's box under "Wrong name or password".
    if (["", "text", "search"].includes(element.getAttribute("type") ?? "") &&
        (/pass(word|wd|phrase|code)|pwd/.test(own) || /^pass(word|phrase|code)\W*$/.test(beside))) return password();
    return null;
  };

  /** What a button or link named so does, as the user would ask about it: pay, send or delete. */
  const namedKind = (name) =>
    /\b(buy|pay|purchase|checkout|check out|place order|order now|subscribe)\b/i.test(name) ? "pay"
      : /\bsend\b/i.test(name) ? "send"
      : /\b(delete|remove|erase|destroy)\b/i.test(name) ? "delete" : null;

  /** The most of what a control draws that counts as its words, as of a name shown: a card's paragraph doesn't. */
  const MOST_WORDS = 80;

  /**
   * The words a control draws, whatever its label says: its text, whole, and each picture's, button's and tooltip's. Its
   * text is read as its name's is, hidden by opacity or for screen readers too, and without that, so such text can't
   * make what's seen too long. Never what another control in it draws, unless that takes the control's own click.
   */
  const drawnIn = (control) => {
    const texts = [];
    const marks = [];
    let size = 0;
    const box = control.getBoundingClientRect();
    const another = (element) => {
      const role = roleOf(element);
      if (!role && !element.hasAttribute("onclick") && !handled().has(element)) return false;
      const own = element.getBoundingClientRect();
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
      const middle = own.left <= x && x <= own.right && own.top <= y && y <= own.bottom;
      return !middle || (role && getComputedStyle(element).pointerEvents !== "none");
    };
    const walk = (element, outer) => {
      if (element !== control && another(element)) return;
      if (element.localName === "title") marks.push(element.textContent);
      const style = getComputedStyle(element);
      if (!element.checkVisibility() && style.display !== "contents") return;
      const drawn = style.visibility === "visible";
      const rect = element.getBoundingClientRect();
      const clipped = style.overflow !== "visible" && style.display !== "contents" && (rect.width <= 1 || rect.height <= 1);
      const seen = outer && style.opacity !== "0" && !clipped;
      if (drawn) {
        marks.push(element.getAttribute("alt"), element.getAttribute("title"));
        if (element.localName === "input" && ["button", "submit", "reset"].includes(element.type)) marks.push(element.value);
        if (element.localName === "svg" || element.getAttribute("role") === "img") marks.push(element.getAttribute("aria-label"));
      }
      const slotted = element.localName === "slot" ? element.assignedNodes({ flatten: true }) : [];
      for (const child of slotted.length ? slotted : (element.shadowRoot ?? element).childNodes) {
        if (child.nodeType === Node.ELEMENT_NODE) walk(child, seen);
        else if (child.nodeType === Node.TEXT_NODE && drawn) {
          texts.push({ text: child.data, seen });
          if (seen) size += clean(child.data).length;
        }
        if (size > MOST_WORDS) return;
      }
    };
    walk(control, true);
    if (size > MOST_WORDS) return [];
    // Words split over elements read as one where the page draws them so.
    const whole = [texts.filter((each) => each.seen), texts].flatMap((some) => [" ", ""].map((by) => some.map((each) => each.text).join(by)));
    return [...whole, ...marks].map(clean).filter((words) => words && words.length <= MOST_WORDS);
  };

  /** What a control's name and the words it draws say it does, paying first, and those words where its name doesn't say it. */
  const saidBy = (element) => {
    const named = namedKind(nameOf(element));
    const drawn = drawnIn(element).map((words) => ({ kind: namedKind(words), words })).filter(({ kind }) => kind && kind !== named);
    const kinds = ["pay", "send", "delete"].filter((kind) => kind === named || drawn.some((each) => each.kind === kind));
    return { kinds, words: drawn.find((each) => each.kind === kinds.find((kind) => kind !== named))?.words };
  };

  const isPassword = (element) => fieldKind(element) === "credentials";
  /** A box for a card's number or security code. */
  const isCardSecret = (element) => fieldKind(element) === "card" && (cardBox.secret(element) ||
    !/\bcc-exp|expiry|expiration/i.test(`${element.getAttribute("autocomplete") || ""} ${element.name} ${element.id} ${nameOf(element)}`));
  /** A password field the agent may not act in: all of them, but at Auto and Full (`allowPassword`). */
  const handsOff = (...elements) => !op.allowPassword && elements.some(isPassword);
  const HANDS_OFF = "That is a password field, and only the user fills those in, so nothing was done. Ask them to sign in in this tab, and go on when they say so.";

  /** The private kind a filled field of `scope` holds (`also` counts as filled), if any. */
  const filledKind = (scope, also) => {
    for (const field of scope.querySelectorAll("input, textarea")) {
      const kind = fieldKind(field);
      if (kind && (field === also || field.value)) return kind;
    }
    return null;
  };

  /** What a control submits with: its form, else the nearest that holds it and a filled private field, however far. */
  const scopeOf = (element) => {
    const form = element.form || element.closest("form");
    if (form) return form;
    if (filledKind(element.getRootNode())) {
      for (let around = element.parentElement; around; around = around.parentElement) if (filledKind(around)) return around;
    }
    return element.parentElement || document;
  };

  /** Every element under `root`, open shadow roots included, in document order. */
  const each = function* (root) {
    for (const child of root.children) {
      yield child;
      if (child.shadowRoot) yield* each(child.shadowRoot);
      yield* each(child);
    }
  };

  /** `seen`: each ref's control as the last read said it, which a page reusing the node for another mustn't pass for. */
  const refs = () => {
    // A frame named anew has none of its old refs.
    if (window.__brigadierRefs?.frame !== op.frame) window.__brigadierRefs = undefined;
    return (window.__brigadierRefs ??= { frame: op.frame, next: 1, byRef: new Map(), of: new WeakMap(), seen: new Map() });
  };

  const find = (ref) => {
    if (op.isolated) return refs().byRef.get(ref)?.deref() ?? null;
    for (const element of each(document)) if (element.getAttribute(REF) === ref) return element;
    return null;
  };

  const refOf = (element) => {
    if (op.isolated) {
      const store = refs();
      let own = store.of.get(element);
      if (!own) {
        own = `${op.frame ?? ""}e${store.next++}`;
        store.of.set(element, own);
        store.byRef.set(own, new WeakRef(element));
      }
      return own;
    }
    let ref = element.getAttribute(REF);
    if (ref) return ref;
    const root = document.documentElement;
    const next = Number(root.getAttribute(NEXT)) || 1;
    root.setAttribute(NEXT, String(next + 1));
    ref = `e${next}`;
    element.setAttribute(REF, ref);
    return ref;
  };

  /** A frame's place among the page's, to match what it holds to its line of a read. */
  const frameAt = (element) => [...each(document)].filter((other) => roleOf(other) === "frame").indexOf(element);

  const SKIP = new Set(["script", "style", "noscript", "template", "head", "meta", "link"]);
  const BLOCK = /^(address|article|aside|blockquote|br|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)$/;

  /** What an input takes, where its role doesn't say it, in the form typing it takes. */
  const TYPES = {
    date: "date YYYY-MM-DD", time: "time HH:MM", "datetime-local": "date and time YYYY-MM-DDTHH:MM", month: "month YYYY-MM",
    week: "week YYYY-Www", number: "number", email: "email", url: "web address", tel: "phone number", color: "color",
  };

  /** What state a control is in, each as a read says it. */
  const statesOf = (element, role) => {
    const states = [];
    const aria = (name) => element.getAttribute(`aria-${name}`);
    if (element.localName === "input" && TYPES[element.type]) states.push(TYPES[element.type]);
    if (["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"].includes(role)) {
      const part = element.indeterminate || aria("checked") === "mixed";
      states.push(part ? "partly checked" : (element.checked ?? aria("checked") === "true") ? "checked" : "not checked");
    }
    if (element.multiple) states.push("multiple");
    if (element.readOnly || aria("readonly") === "true") states.push("read-only");
    const open = element.localName === "summary" && element.parentElement?.localName === "details" ? String(element.parentElement.open) : aria("expanded");
    if (open === "true" || open === "false") states.push(open === "true" ? "expanded" : "collapsed");
    if (aria("selected") === "true") states.push("selected");
    if (aria("pressed") === "true") states.push("pressed");
    if (aria("current") && aria("current") !== "false") states.push("current");
    if (role !== "draggable" && element.getAttribute("draggable") === "true") states.push("draggable");
    if (role === "scroll panel") states.push(`more ${moreIn(element).join(", ")}`);
    if (element.disabled || aria("disabled") === "true") states.push("disabled");
    return states.map((state) => ` (${state})`).join("");
  };

  /** A link's address, short: from the site's root on its own site, only the #part on its own page, and without what tracks a click. */
  const here = URL.parse(document.baseURI);
  const linkTo = (href) => {
    const url = URL.parse(href, document.baseURI);
    if (!url) return shownUrl(href, false);
    for (const name of [...url.searchParams.keys()]) if (/^(utm_.*|gclid|fbclid)$/.test(name)) url.searchParams.delete(name);
    const whole = shownUrl(url.href, false);
    if (url.origin !== here?.origin || !whole.startsWith(`${url.origin}/`)) return whole;
    if (url.hash && url.pathname === here.pathname && url.search === here.search) return whole.slice(whole.indexOf("#"));
    return whole.slice(url.origin.length);
  };

  /** The line of what shows at the middle of the screen, or of the panel just scrolled, and whether what holds that is scrolled. */
  const onScreen = (nodes) => {
    const { x, y } = op.look ?? { x: innerWidth / 2, y: innerHeight / 2 };
    const off = (from, to, middle) => Math.max(from - middle, middle - to, 0);
    let [at, least, scrolled] = [0, Infinity, false];
    for (let up = deepest(x, y); up; up = around(up)) {
      scrolled ||= up.scrollTop > 0;
      if (least < Infinity) continue;
      nodes.forEach((node, index) => {
        if (!within(up, node)) return;
        const rect = node.getBoundingClientRect();
        const far = off(rect.left, rect.right, x) + off(rect.top, rect.bottom, y);
        if (far <= least) [at, least] = [index, far];
      });
    }
    return { at, scrolled };
  };

  const read = (most) => {
    const part = op.target ? target() : null;
    if (part?.error) return part;
    const lines = [];
    // The element each line is of.
    const nodes = [];
    let line = "";
    let from = null;
    const push = (text, node) => {
      lines.push(text);
      nodes.push(node);
    };
    const add = (text, node) => {
      if (!from && clean(text)) from = node;
      line += ` ${text}`;
    };
    const flush = () => {
      const text = clean(line);
      if (text) push(text, from);
      line = "";
      from = null;
    };
    /** An editor whose words take more than a value's room: they are read as the page's are. */
    const isLong = (element) => element.isContentEditable && ["textbox", "searchbox", "combobox"].includes(roleOf(element)) && !fieldKind(element) &&
      (clean(element.innerText).length > 80 || /\n/.test((element.innerText || "").trim()));
    const describe = (element, role) => {
      const ref = refOf(element);
      const whole = element === part?.element ? Infinity : undefined;
      const said = saidOf(element);
      if (op.isolated) refs().seen.set(ref, said);
      let text = `[${ref}] ${whole ? saidOf(element, whole) : said}`;
      if (["textbox", "searchbox", "combobox", "slider", "spinbutton"].includes(role) || (element.localName === "input" && ["color", "file"].includes(element.type))) {
        const value = isLong(element) ? "" : element.isContentEditable ? element.innerText
          : element.localName === "select" ? [...element.selectedOptions].map((option) => clean(option.text)).join(", ")
          : element.type === "file" ? [...element.files].map((file) => file.name).join(", ") : element.value;
        // A card number or code is never read out, only whether it is filled.
        if (fieldKind(element)) text += value ? " (filled)" : "";
        else if (value) text += ` value=${quoted(value, whole)}`;
        if (element.localName === "select") {
          const options = [...element.options].slice(0, whole ?? 12).map((option) => clean(option.text));
          text += ` options=${JSON.stringify(options)}`;
          if (element.options.length > options.length) text += ` (+${element.options.length - options.length} more options: snapshot --ref ${ref})`;
        }
      }
      if (role === "link") {
        const href = element.getAttribute("href") || "";
        if (href && !href.startsWith("javascript:")) text += ` -> ${cut(linkTo(href), whole ?? 100)}`;
      }
      text += statesOf(element, role);
      const kind = fieldKind(element);
      if (kind) text += ` (${{ credentials: "password", card: "card", oneTimeCode: "one-time code" }[kind]} field)`;
      if (op.mark && role === "frame") text += ` ${op.mark}:${frameAt(element)}`;
      return text;
    };
    // A label's own text is its control's name, read with the control.
    // A display: contents wrapper passes `shown` with no box: its own text shows only while it's
    // visible (its elements check their own).
    const visit = (child, labelling, quiet) => {
      if (child.nodeType === Node.TEXT_NODE) {
        if (!quiet) add(child.textContent, around(child));
        return;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) return;
      const tag = child.localName;
      if (SKIP.has(tag) || !shown(child)) return;
      const role = roleOf(child);
      if (role) {
        flush();
        // Nothing of a password field but that it is there: no ref to use, no name or value. At Auto and Full
        // (`allowPassword`) it has a ref to type into, and still only (filled), never its value.
        const hidden = isPassword(child) && !op.allowPassword;
        push(hidden ? "(A password field, hidden: only the user fills it in.)" : describe(child, role), child);
        // What an editor holds, and what the one control asked for does, is set in under it.
        if (!hidden && (isLong(child) || (child === part?.element && !fieldKind(child) && !["select", "textarea", "iframe", "frame"].includes(tag)))) {
          const first = lines.length;
          walk(child.shadowRoot ?? child);
          flush();
          for (let at = first; at < lines.length; at++) lines[at] = `  ${lines[at]}`;
        }
        return;
      }
      const block = BLOCK.test(tag);
      if (block) flush();
      // What it holds is read too: a card's own buttons are controls of theirs.
      const word = labelling ? null : wordOf(child);
      if (word) {
        flush();
        push(describe(child, word), child);
        if (tag === "canvas") return;
      }
      const heading = /^h[1-6]$/.test(tag) && !child.querySelector("a, button, input");
      if (heading) {
        const text = clean(child.querySelector("slot") ? deepText(child) : child.innerText);
        if (text) push(`${"#".repeat(Number(tag[1]))} ${text}`, child);
        return;
      }
      if (tag === "slot") {
        for (const assigned of child.assignedNodes({ flatten: true })) visit(assigned, labelling, quiet);
        return;
      }
      if (tag === "img" && child.alt) add(`[image: ${cut(clean(child.alt))}]`, child);
      // One the page defined that draws with nothing to read keeps it in a closed shadow root, most likely.
      if (tag.includes("-") && !child.shadowRoot && child.matches(":defined") && !clean(child.textContent) && !child.childElementCount && child.offsetWidth >= 100 && child.offsetHeight >= 20) {
        flush();
        push(`(<${tag}> shows something that can't be read here: a screenshot shows it.)`, child);
      }
      if (child.shadowRoot) walk(child.shadowRoot, labelling);
      else walk(child, labelling || (tag === "label" && child.control !== null && child.contains(child.control)));
      if (block) flush();
    };
    const walk = (node, labelling = false) => {
      const quiet = labelling || (node.nodeType === Node.ELEMENT_NODE &&
        getComputedStyle(node).display === "contents" && getComputedStyle(node).visibility !== "visible");
      for (const child of node.childNodes) visit(child, labelling, quiet);
    };
    if (part) visit(part.element);
    else if (document.body && roleOf(document.body)) visit(document.body);
    else if (document.body) walk(document.body);
    flush();
    if (part && !lines.length) return { error: `${op.target} isn't showing now, so there is nothing of it to read.` };
    let text = lines.join("\n");
    if (!op.mark && text.length > most) {
      const rest = text.length - most;
      text = `${text.slice(0, most)}\n(The page goes on: ${rest} more characters not shown.)`;
    }
    return { url: location.href, title: document.title, text, ...onScreen(nodes) };
  };

  /** What has the focus, through open shadow roots. */
  const deepFocused = () => {
    let focused = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    return focused;
  };

  const labelOf = (element) => `${controlOf(element) || element.localName} ${quoted(nameOf(element))}`;

  /** The place on the last picture of the page a target names instead of a ref ("300,200"). */
  const spot = /^(\d+),(\d+)$/.exec(op.target ?? "")?.slice(1).map(Number);
  /**
   * The page as the picture the agent is about to get shows it, till what is at a place in it may be another thing:
   * what scrolled and what came since, the page's size, and the dialogs over it.
   * shortcut: something hidden before and shown since without a dialog's role isn't seen; look at styles too if that matters.
   */
  const pictured = () => {
    window.__brigadierPictured?.end();
    const since = new Set();
    const size = () => `${innerWidth}:${innerHeight}:${scrollX}:${scrollY}:${modals()}`;
    const was = size();
    const scrolled = (event) => { since.add(event.target); };
    const observer = new MutationObserver((records) => {
      for (const { addedNodes } of records) for (const node of addedNodes) since.add(node);
      // A page that never stops changing isn't kept hold of: its picture is old by then.
      if (since.size > 5000) window.__brigadierPictured?.end();
    });
    const end = () => {
      observer.disconnect();
      removeEventListener("scroll", scrolled, true);
      window.__brigadierPictured = undefined;
    };
    addEventListener("scroll", scrolled, true);
    observer.observe(document, { subtree: true, childList: true });
    window.__brigadierPictured = { end, holds: (hit) => size() === was && ![...since].some((each) => within(each, hit)) };
  };

  const target = () => {
    if (spot) {
      const hit = deepest(...spot);
      if (!hit) return { error: `${op.target} is outside the page's visible part.` };
      if (!window.__brigadierPictured?.holds(hit)) return { error: `You have no screenshot of the page as it is now, so nothing was done at ${op.target}: take one with \`screenshot\`, without --full or --ref, and give a place in it.` };
      for (let at = hit; at; at = around(at)) if (controlOf(at)) return { element: at };
      return { element: hit };
    }
    const element = find(op.target);
    if (!element || !element.isConnected) {
      return { error: `There is no ${op.target} on the page now: read it again for its controls' refs.` };
    }
    const was = op.isolated && refs().seen.get(op.target);
    const now = saidOf(element);
    if (was && was !== now) return { error: `${op.target} is now ${now}, not ${was}, so nothing was done: read it again for its controls' refs.` };
    return { element };
  };

  const EFFECT_EVENTS = ["focusin", "input", "change"];
  /** The effect of input itself, including changes before the shell starts waiting for the page. */
  const watchEffect = () => {
    window.__brigadierEffect?.stop();
    const focused = deepFocused();
    const value = () => focused && !isPassword(focused) ? focused.value : undefined;
    const before = value();
    let changed = false;
    const mark = () => { changed = true; };
    const observer = new MutationObserver(mark);
    const stop = () => {
      observer.disconnect();
      for (const event of EFFECT_EVENTS) document.removeEventListener(event, mark, true);
      clearTimeout(cap);
      if (window.__brigadierEffect?.stop === stop) window.__brigadierEffect = undefined;
    };
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    for (const event of EFFECT_EVENTS) document.addEventListener(event, mark, true);
    const cap = setTimeout(stop, 1000);
    window.__brigadierEffect = { stop, changed: () => changed || observer.takeRecords().length > 0 || focused !== deepFocused() || value() !== before };
  };

  /** The dialogs over the page. */
  const modals = () => [...document.querySelectorAll("dialog:modal, [aria-modal='true']")].filter(boxed).map(refOf);
  /** Which document this is: a ref means nothing in another, which may have its own of that name. */
  const page = performance.timeOrigin;
  /** A refusal that waiting may change. */
  const later = (error, waits) => (op.waits ? { error, waits, modals: modals(), page } : { error });
  /** Takes no input, by its own attribute, its fieldset's, or an aria-disabled on it or around it. */
  const disabled = (element) => {
    for (let at = element; at; at = around(at)) {
      if (at.getAttribute("aria-disabled") === "true" || at.hasAttribute("inert")) return true;
    }
    return Boolean(element.disabled) || element.matches(":disabled");
  };
  /** What keeps a control from being used that may pass: it doesn't show, or it's disabled. */
  const unready = (element, words = `${op.target} is disabled.`) =>
    !shown(element) ? later(`${op.target} doesn't show now.`, "it to show")
      : disabled(element) ? later(words, "it to be enabled") : null;

  /** The next frame; nothing where none comes within `most` ms. */
  const frame = (most) => new Promise((next) => {
    requestAnimationFrame(next);
    setTimeout(next, most);
  });
  /** Whether it, or what it's in, has an animation that never ends: its box never will be the same. */
  const endless = (element) => {
    for (let at = element; at; at = around(at)) if (at.getAnimations().some((each) => each.effect?.getComputedTiming().iterations === Infinity)) return true;
    return false;
  };
  /** Whether the control's box changes. One that pulses for ever about its middle is where its click goes all along. */
  const moves = async (element) => {
    // Nothing moves by frames on a page that's hidden, and its timers are held back; the pointer's own look is after it paints.
    if (document.hidden) return false;
    for (let from = element.getBoundingClientRect(), frames = 0; frames < 2; frames++) {
      // None in two frames' time: the page doesn't paint, so nothing moves. Once it does, a late frame is waited for.
      if (!(await frame(frames ? 100 : 33))) return false;
      const to = element.getBoundingClientRect();
      const changed = (side) => Math.abs(to[side] - from[side]) > 0.5;
      if (["left", "top", "right", "bottom"].some(changed)) {
        const off = Math.abs(to.left + to.right - from.left - from.right) > 1 || Math.abs(to.top + to.bottom - from.top - from.bottom) > 1;
        if (off || Math.min(from.width, from.height, to.width, to.height) < 1 || !endless(element)) return true;
      }
      from = to;
    }
    return false;
  };
  const refused = (error) => ({ error: `The page refused it: ${error && error.message ? error.message : String(error)}` });
  /** What `verb` does, or, for the look before it, whether what `stop` has nothing against is still. */
  const still = (verb, ...stops) => {
    if (!op.still) return verb();
    const before = modals();
    const look = async () => {
      const found = target();
      if (found.error) return found;
      const answers = stops.map((stop) => stop(found.element)).filter((answer) => answer && !answer.point);
      // What no waiting changes is said at once, whatever else it would wait for.
      const stopped = answers.find((answer) => !answer.waits) ?? answers[0];
      if (stopped) return stopped;
      // Keys go in wherever a field is.
      const placed = op.kind === "click" || op.kind === "hover";
      if (placed && (await moves(found.element))) return later(op.kind === "click" ? `${op.target} keeps moving, so it wasn't clicked. Try again in a moment.` : `${op.target} keeps moving, so nothing was done.`, "it to stop moving");
      return { still: true, modals: modals(), page };
    };
    return look().catch(refused).then((answer) => ({ ...answer, before }));
  };

  /** Asks the user first, unless their yes covers every one of `reasons`: why, and the control as the page names it, with the `words` it draws that ask. */
  const ask = (reasons, element, words) => {
    const needed = reasons.filter(Boolean);
    // The yes was for this page, at this address, and for what the control was then: not for what it became. One for the
    // session covers no paying, card, password, code or sign-in.
    const here = op.address ?? location.href;
    const yes = op.approved && op.approved === here;
    const covers = (each) => (op.covered ? ["action", "delete", "send", "script"].includes(each) : each === "action" || !op.approvedFor || op.approvedFor.includes(each));
    const sensitive = needed.find((each) => !yes || !covers(each));
    if (!sensitive) return null;
    const what = `${labelOf(element)}${words ? `, which shows ${quoted(words)}` : ""}`;
    return { ask: { sensitive, reasons: needed, what }, url: here };
  };

  /** What a click on the control is refused or asked for, as it is now. */
  const clickStop = (element) => {
    if (handsOff(element)) return { error: HANDS_OFF };
    // A click on the frame itself lands on whatever it draws there.
    if (FRAMES.has(element.localName)) return { error: `${op.target} is a frame, so nothing was clicked: click a control in it by its own ref, such as f1e2. With none in a new read, agents can't see into it: ask the user.` };
    // A control with no role acts as a button does, whatever it's made of, so it asks as one.
    const role = controlOf(element) || "clickable";
    const kind = ["button", "clickable", "canvas"].includes(role) ? filledKind(scopeOf(element)) || op.elsewhere : null;
    // Bare ground at a place, or what a drag starts or ends on, holds much that a click there isn't on.
    const ground = !controlOf(element) && (op.drag || (spot && element.innerText?.length > MOST_WORDS));
    const said = ["button", "link", "clickable"].includes(role) && !ground ? saidBy(element) : null;
    return ask([op.declared, kind, ...(said?.kinds ?? []), op.always && "action"], element, said?.words) ?? unready(element);
  };

  /** What Enter in a field presses, as its click would say: its form's default button, else the first button it submits with. */
  const submitKinds = (element) => {
    const form = element.form || element.closest("form");
    const button = form ? [...form.elements].find((each) => each.type === "submit" || each.type === "image")
      : scopeOf(element).querySelector("button, input[type=submit], input[type=image], [role=button]");
    return button ? saidBy(button).kinds : [];
  };

  /** What typing in the field asks for, as it is now: a card or code field as what it is, whatever the agent declared, so the card never shows the secret typed into it. */
  const typeAsk = (element) => {
    const own = fieldKind(element);
    const submits = op.submit ? submitKinds(element) : [];
    return ask([own, op.declared, own || (op.submit ? filledKind(scopeOf(element), element) || op.elsewhere : null), ...submits, op.always && "action"], element);
  };

  /** Where the cursor shows a control the agent reached without the pointer (a key, a scroll): its middle, kept on the page. */
  const seenOf = (element) => {
    const rect = element === document.body ? null : element.getBoundingClientRect();
    if (!rect || !(rect.width || rect.height)) return undefined;
    return { x: Math.min(Math.max(rect.left + rect.width / 2, 8), innerWidth - 8), y: Math.min(Math.max(rect.top + rect.height / 2, 8), innerHeight - 8) };
  };

  const point = (element, type) => {
    const rect = element.getBoundingClientRect();
    const init = {
      bubbles: true, cancelable: true, composed: true, view: window, button: 0,
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
    };
    const Kind = type.startsWith("pointer") && window.PointerEvent ? PointerEvent : MouseEvent;
    return element.dispatchEvent(new Kind(type, { ...init, pointerType: "mouse", isPrimary: true }));
  };

  /** The element at a point of the page, through open shadow roots. */
  const deepest = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };
  const within = (outer, inner) => {
    for (let at = inner; at; at = at.parentNode || at.host) if (at === outer) return true;
    return false;
  };

  const FRAMES = new Set(["iframe", "frame", "fencedframe", "object", "embed"]);
  /** Where real input reaches the control, or what is over it; null when it has no place to click. */
  const placeOf = (element) => {
    const rects = element.getClientRects();
    const rect = rects.length ? rects[0] : null;
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const [x, y] = spot ?? [rect.left + rect.width / 2, rect.top + rect.height / 2];
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
    const hit = deepest(x, y);
    const label = hit?.closest?.("label");
    if (hit && !within(element, hit) && !within(hit, element) && !label?.contains(element) && label?.control !== element) {
      const role = controlOf(hit);
      return later(`${op.target} is covered by ${role || hit.localName} ${quoted(nameOf(hit) || hit.innerText || "")}: deal with that first.`, "what covers it to go");
    }
    const hovering = op.kind === "hover";
    // What a frame holds can't be seen here, and the click would be its.
    if (!hovering && hit && hit !== element && FRAMES.has(hit.localName)) {
      return { error: `${op.target}'s middle is a frame, so nothing was clicked: click a control in it by its own ref, such as f1e2. With none in a new read, agents can't see into it: ask the user.` };
    }
    const roled = roleOf(element) || op.drag;
    let depth = 1;
    if (!roled || within(element, hit)) {
      // A card's middle may be a control it holds, whose click is another. One with a role is read with no refs for what it holds, so there it asks.
      for (let at = hit; at && at !== element; at = around(at), depth++) {
        const role = controlOf(at);
        if (role && !roled) return { error: `${op.target}'s middle is its ${role} ${quoted(nameOf(at))}, so clicking it would click that: use that one's own ref.` };
        // A handler set with addEventListener can't be seen: what is named as a sensitive control may be one, so it asks.
        const said = !hovering && !op.drag && (role || !roled) && within(element, at) ? saidBy(at) : null;
        const asked = said && ask(said.kinds, at, said.words);
        if (asked) return asked;
      }
    }
    // `depth`: how many elements up from the middle the control is, for the shell's look for closed shadow roots.
    return { point: { x, y, depth: within(element, hit) ? depth : 1 } };
  };

  const click = () => {
    const found = target();
    if (found.error) return found;
    const { element } = found;
    const stop = clickStop(element);
    if (stop) return stop;
    if (op.trusted) {
      if (!spot) element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const place = placeOf(element);
      if (place) return place;
      // Don't silently bypass trusted input / --confirm with a synthetic click when element is off-screen or zero-rect.
      return later(`${op.target} has no clickable area in view now.`, "it to be clickable");
    }
    element.scrollIntoView({ block: "center", inline: "center" });
    watchEffect();
    point(element, "pointerdown");
    point(element, "mousedown");
    element.focus?.({ preventScroll: true });
    point(element, "pointerup");
    point(element, "mouseup");
    element.click();
    return { done: true };
  };

  const NO_KEYBOARD = `${op.target} can't take the keyboard: click it, or press without --ref.`;

  /**
   * Where a press's key goes, looked at first: never a password field or a frame we can't see into, and Enter or
   * Space on a sensitive control asks as its click or submit would.
   */
  const pressStop = (element) => {
    if (handsOff(element, deepFocused())) return { error: HANDS_OFF };
    if (element.localName === "iframe" || element.localName === "frame") return { error: "The focus is inside a frame, which agents can't see into, so no key was sent." };
    const role = element === document.body ? null : controlOf(element);
    const activates = op.key === "Enter" || op.key === "Space";
    let kind = null;
    let said = null;
    if (activates && (role === "button" || role === "link" || role === "clickable")) {
      kind = role === "button" || role === "clickable" ? filledKind(scopeOf(element)) || op.elsewhere : null;
      said = saidBy(element);
    } else if (op.key === "Enter" && element !== document.body) {
      kind = fieldKind(element) || filledKind(scopeOf(element), element) || op.elsewhere;
      // Shift+Enter in a text area is a new line; a plain Enter there may send, as a composer's does by its script.
      const newline = op.modifiers?.includes("shift") && (element.localName === "textarea" || element.isContentEditable);
      said = { kinds: newline ? [] : submitKinds(element) };
    } else if (op.key !== "Tab" && op.key !== "Escape") {
      // A key into a card or code field asks as typing there does: presses mustn't fill it by the character.
      kind = fieldKind(element);
    }
    return ask([op.declared, kind, ...(said?.kinds ?? []), op.always && "action"], element, said?.words) ?? (op.target ? unready(element, NO_KEYBOARD) : null);
  };

  /** Whether a frame is drawn upright and in its own proportions, as a point of it can be told on the page. */
  const straight = (element) => {
    for (let at = element; at; at = at.assignedSlot || around(at)) {
      const { transform, rotate, scale, offsetPath } = getComputedStyle(at);
      const { a, b, c, d, is2D } = new DOMMatrix(transform);
      if (!is2D || Math.max(Math.abs(b), Math.abs(c), Math.abs(a - d)) > 0.001 || a <= 0) return false;
      if (rotate !== "none" || offsetPath !== "none" || !/^(none|[\d.]+)$/.test(scale)) return false;
    }
    return true;
  };

  /**
   * Where a frame's page is drawn on this one, and how large, by its `width` in its own pixels: for `at`, a point of its
   * page, only if nothing here covers it; for `over`, a point of this one, only if the frame is what's there.
   */
  const frameBox = (element) => {
    const who = op.target || "That frame";
    if (!shown(element)) return later(`${who} doesn't show now.`, "it to show");
    if (!straight(element)) return { error: `${who} is in a frame the page draws turned or stretched, where its place can't be told, so nothing was done: use another control, or ask the user.` };
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const drawn = element.offsetWidth ? rect.width / element.offsetWidth : 0;
    const [left, right, top] = ["paddingLeft", "paddingRight", "paddingTop"].map((side) => parseFloat(style[side]) || 0);
    const width = (element.clientWidth - left - right) * drawn;
    if (!(width > 0 && rect.height > 0 && op.width > 0)) return later(`${who} doesn't show now.`, "it to show");
    // The frame's own width is told in whole pixels.
    const scale = Math.abs(width - op.width) <= 1 ? 1 : width / op.width;
    const box = { x: rect.left + (element.clientLeft + left) * drawn, y: rect.top + (element.clientTop + top) * drawn, scale, viewport: { width: innerWidth, height: innerHeight } };
    const spot = op.over ?? (op.at && { x: box.x + op.at.x * scale, y: box.y + op.at.y * scale });
    if (!spot) return box;
    if (spot.x < 0 || spot.y < 0 || spot.x >= innerWidth || spot.y >= innerHeight) return later(`${who} has no clickable area in view now.`, "it to be clickable");
    const hit = deepest(spot.x, spot.y);
    if (hit === element) return box;
    return later(`${who} is covered by ${hit ? `${controlOf(hit) || hit.localName} ${quoted(nameOf(hit) || hit.innerText || "")}` : "something"} of the page around its frame: deal with that first.`, "what covers it to go");
  };

  /** With a ref, that control takes the focus. */
  const press = () => {
    let element;
    if (op.target) {
      const found = target();
      if (found.error) return found;
      element = found.element;
    } else element = deepFocused() || document.body;
    const stop = pressStop(element);
    if (stop) return stop;
    if (op.target) {
      element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      element.focus?.({ preventScroll: true });
      const focused = deepFocused();
      if (!focused || !within(element, focused)) return { error: NO_KEYBOARD };
      // Its focus handler may have made it a password field meanwhile.
      if (handsOff(element, focused)) return { error: HANDS_OFF };
    }
    return { done: true, seen: seenOf(element) };
  };

  const setValue = (element, value) => {
    const proto = element.localName === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(element, value);
    else element.value = value;
  };

  const key = (element, type) =>
    element.dispatchEvent(new KeyboardEvent(type, {
      key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true,
    }));

  /** A slider or a colour, which takes its value whole. */
  const takesValue = (element) => element.localName === "input" && ["range", "color"].includes(element.type);

  const typeStop = (element) => {
    if (handsOff(element)) return { error: HANDS_OFF };
    const role = roleOf(element);
    if (op.options && element.localName !== "select") return { error: `${op.target} isn't a list the browser draws (it is a ${role || element.localName}), so \`select\` can't choose in it: click it, read the page, and click its options.` };
    if (role === "slider" && !takesValue(element)) return { error: `${op.target} is a slider of the page's own, which takes no typing: \`press ArrowRight --ref ${op.target}\` or ArrowLeft moves it, or \`drag\` it.` };
    if (element.localName !== "select" && !takesValue(element) && !["textbox", "searchbox", "combobox", "spinbutton"].includes(role)) {
      return { error: `${op.target} isn't a field to type in (it is a ${role || element.localName}).` };
    }
    const asked = typeAsk(element);
    if (asked) return asked;
    if (disabled(element) || element.readOnly || element.getAttribute("aria-readonly") === "true") return later(`${op.target} can't be typed in now.`, "it to be editable");
    return unready(element);
  };

  const type = () => {
    const found = target();
    if (found.error) return found;
    const { element } = found;
    const stop = typeStop(element);
    if (stop) return stop;
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    element.focus({ preventScroll: true });
    if (element.localName === "select") {
      const chosen = [];
      for (const words of op.options ?? [op.text]) {
        const option = [...element.options].find((each) => clean(each.text).toLowerCase() === clean(words).toLowerCase() || each.value === words);
        if (!option) return { error: `${op.target} has no option ${quoted(words)}.` };
        if (option.disabled || option.parentElement.disabled) return { error: `${op.target}'s option ${quoted(words)} is disabled.` };
        chosen.push(option);
      }
      if (chosen.length > 1 && !element.multiple) return { error: `${op.target} takes one option.` };
      if (element.multiple) for (const each of element.options) each.selected = chosen.includes(each);
      else chosen[0].selected = true;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (takesValue(element)) {
      const was = element.value;
      const wanted = clean(op.text).toLowerCase();
      setValue(element, wanted);
      if (element.type === "range" ? !wanted || Number(element.value) !== Number(wanted) : element.value !== wanted) {
        setValue(element, was);
        const takes = element.type === "range" ? `a number from ${element.min || 0} to ${element.max || 100}${element.step === "any" ? "" : ` in steps of ${element.step || 1}`}` : "a colour as # and six hex digits";
        return { error: `${op.target} takes ${takes}, not ${quoted(op.text)}. It is still ${was}.` };
      }
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (op.trusted && typeof op.text === "string") {
      // Only where it is: the cursor goes there first, then { kind: "insert" } (works for clearing to "" too).
      const rect = element.getBoundingClientRect();
      return { point: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } };
    } else if (element.isContentEditable) {
      document.getSelection()?.selectAllChildren(element);
      document.execCommand("insertText", false, op.text);
    } else {
      setValue(element, op.text);
      element.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: op.text }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (op.submit) {
      const going = key(element, "keydown");
      key(element, "keypress");
      key(element, "keyup");
      const form = element.form;
      if (going && form && element.localName !== "textarea") form.requestSubmit();
    }
    watchEffect();
    return { done: true };
  };

  /**
   * Where the wheel goes for a scroll and how far, most of what shows: the page, or with a target the panel there, the
   * nearest around it that scrolls that way.
   */
  const scroll = () => {
    const sideways = op.way === "left" || op.way === "right";
    const back = op.way === "up" || op.way === "left";
    const by = (width, height) => ({ scroll: Math.round((sideways ? width : height) * 0.8) * (back ? -1 : 1), sideways });
    if (!op.target) return { point: { x: innerWidth / 2, y: innerHeight / 2 }, ...by(innerWidth, innerHeight) };
    const found = target();
    if (found.error) return found;
    if (!op.way) {
      if (!spot) found.element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      return { done: true, seen: seenOf(found.element) };
    }
    const room = (at) => (sideways ? at.scrollWidth - at.clientWidth : at.scrollHeight - at.clientHeight);
    const rolls = (at) => at !== document.body && at !== document.documentElement && room(at) > 1 && /auto|scroll/.test(getComputedStyle(at)[sideways ? "overflowX" : "overflowY"]);
    let panel = found.element;
    while (panel && !rolls(panel)) panel = around(panel);
    if (!panel) return { error: `Nothing at ${op.target} scrolls ${op.way} by itself.` };
    // At its end a wheel would move the page around it instead. Right to left, a panel starts at 0 and goes below it.
    const at = sideways ? panel.scrollLeft + (getComputedStyle(panel).direction === "rtl" ? room(panel) : 0) : panel.scrollTop;
    if (back ? at < 1 : at > room(panel) - 1) return { error: `${op.target} is scrolled ${op.way} to its end already.` };
    // The panel, not the control in it: that would take the panel back to where the control is.
    if (!spot) panel.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    const rect = panel.getBoundingClientRect();
    const [left, top, right, bottom] = [Math.max(rect.left, 0), Math.max(rect.top, 0), Math.min(rect.right, innerWidth), Math.min(rect.bottom, innerHeight)];
    const [x, y] = [(left + right) / 2, (top + bottom) / 2];
    const hit = right > left && bottom > top ? deepest(x, y) : null;
    if (!hit) return { error: `${op.target} doesn't show now.` };
    if (!within(panel, hit)) return { error: `${op.target} is covered by ${labelOf(hit)}: deal with that first.` };
    return { point: { x, y }, ...by(right - left, bottom - top) };
  };

  /** The file field a control is for: itself, its label's, else the only one in the nearest thing around it that holds any. */
  const fileField = (element) => {
    const isFile = (at) => at?.localName === "input" && at.type === "file";
    const own = element.localName === "label" ? element.control : element;
    if (isFile(own)) return { field: own };
    for (let at = element; at; at = around(at)) {
      const fields = [...each(at)].filter(isFile);
      if (fields.length > 1) return { error: `There are ${fields.length} file fields at ${op.target}: use the ref of the one you mean.` };
      if (fields.length) return { field: fields[0] };
    }
    return { error: `The page has no file field at ${op.target}, so no file was given to it. It may make one only once its button is clicked, which agents can't fill: ask the user to choose the file.` };
  };

  /** Files for a file field always ask, as sending does where the agent named nothing graver: the page gets them at once. */
  const upload = () => {
    const found = target();
    if (found.error) return found;
    const { field, error } = fileField(found.element);
    if (error) return { error };
    if (disabled(field)) return { error: `${op.target} is disabled.` };
    if (op.count > 1 && !field.multiple) return { error: `${op.target} takes one file.` };
    return ask([op.declared, "send", op.always && "action"], found.element) ?? { done: true, label: labelOf(found.element), seen: seenOf(found.element) };
  };

  const hover = () => {
    const found = target();
    if (found.error) return found;
    found.element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    return placeOf(found.element) ?? later(`${op.target} has no place to hover now.`, "it to show");
  };

  /** What an agent's script gave, as text: JSON where it can be, never a field's live value unless the script read one. */
  const evalAnswer = (value) => {
    const seen = new WeakSet();
    const outline = (node) => `<${node.localName}${node.id ? `#${node.id}` : ""}>`;
    const json = JSON.stringify(value, (_key, item) => {
      if (typeof item === "bigint") return `${item}n`;
      if (typeof item === "function") return `(function ${item.name})`;
      if (typeof item === "symbol") return String(item);
      if (item instanceof Element) return outline(item);
      if (item instanceof Error) return `${item.name}: ${item.message}`;
      if (item && typeof item === "object") {
        if (seen.has(item)) return "(seen above)";
        seen.add(item);
        if (item instanceof Map) return Object.fromEntries(item);
        if (item instanceof Set) return [...item];
      }
      return item;
    }, 2);
    return { text: typeof value === "string" ? value : json === undefined ? String(value) : json };
  };

  /** A picked element for the chat: what it is and where, never what a field holds. The shell scrubs this too. */
  const describe = (element) => {
    const password = isPassword(element);
    const field = element.localName === "input" || element.localName === "textarea" || element.localName === "select" || element.isContentEditable;
    const attrs = {};
    for (const { name, value } of element.attributes) {
      if (name === "value" || name === "style" || name.startsWith("on")) continue;
      if (password && !["type", "id", "name", "autocomplete"].includes(name)) continue;
      attrs[name] = cut(value, 200);
    }
    const piece = (node) => {
      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id) && node.getRootNode().querySelectorAll(`#${node.id}`).length === 1) return `#${node.id}`;
      const siblings = node.parentElement ? [...node.parentElement.children].filter((other) => other.localName === node.localName) : [];
      return siblings.length > 1 ? `${node.localName}:nth-of-type(${siblings.indexOf(node) + 1})` : node.localName;
    };
    const parts = [];
    for (let node = element; node && node.nodeType === 1 && node.localName !== "html"; ) {
      parts.unshift(piece(node));
      if (parts[0].startsWith("#")) break;
      if (node.parentElement) {
        node = node.parentElement;
      } else {
        const root = node.getRootNode();
        if (root instanceof ShadowRoot && root.host) {
          parts.unshift("::shadow");
          node = root.host;
        } else {
          break;
        }
      }
    }
    const shortFile = (file) => String(file).replace(/^[a-z]+:\/\/[^/]*\//, "").replace(/[?#].*$/, "").split(/[\\/]/).slice(-3).join("/");
    const fiberKey = Object.keys(element).find((key) => key.startsWith("__reactFiber$"));
    const host = fiberKey ? element[fiberKey] : null;
    let component = null;
    for (let fiber = host; fiber && !component; fiber = fiber.return) {
      const t = fiber.type;
      component = (t && typeof t !== "string" && (t.displayName || t.name || t.render?.displayName || t.render?.name)) || null;
    }
    let source = null;
    if (host?._debugSource) source = `${shortFile(host._debugSource.fileName)}:${host._debugSource.lineNumber}`;
    else if (host?._debugStack?.stack) {
      const frames = String(host._debugStack.stack).split("\n").slice(1).filter((l) => !/node_modules|\.vite\/deps|react-dom|jsx-dev-runtime|react-stack/.test(l));
      const at = frames.map((l) => /\(?((?:https?|file):\/\/[^\s()]+?):(\d+):\d+\)?\s*$/.exec(l)).find(Boolean);
      if (at) source = `${shortFile(at[1])}:${at[2]}`;
    }
    const vue = element.__vueParentComponent?.type;
    if (!component && vue) component = vue.name || vue.__name || null;
    if (!source && vue?.__file) source = shortFile(vue.__file);
    const svelte = element.__svelte_meta?.loc;
    if (!source && svelte) source = `${shortFile(svelte.file)}:${svelte.line}`;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const styles = {};
    for (const name of ["display", "position", "flex-direction", "gap", "color", "background-color", "border", "font-size", "font-weight", "line-height", "font-family", "margin", "padding", "border-radius", "opacity", "z-index"]) {
      const v = style.getPropertyValue(name);
      if (v) styles[name] = v;
    }
    return {
      url: location.href,
      selector: parts.join(" > "),
      tag: element.localName,
      attrs,
      text: field ? "" : cut(clean(element.innerText || element.textContent), 400),
      password,
      component,
      source,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      styles,
    };
  };

  try {
    if (op.page && op.page !== page) return { error: "The page went to another before its control was ready, so nothing was done. Read it again." };
    switch (op.kind) {
      case "read": return read(op.max || 20000);
      case "click": return still(click, clickStop, placeOf);
      case "type": return still(type, typeStop);
      case "sweep": {
        if (op.isolated && window.__brigadierResize === undefined) {
          const viewportSize = () => `${innerWidth}:${innerHeight}:${devicePixelRatio}`;
          let last = viewportSize();
          window.__brigadierResize = 0;
          // Chromium also sends resize events for clipped captures whose viewport size stays the same.
          window.addEventListener("resize", (event) => {
            if (!event.isTrusted) return;
            const size = viewportSize();
            if (size !== last) window.__brigadierResize++;
            last = size;
          });
        }
        const answer = { fields: [], values: [], width: innerWidth, height: innerHeight, scale: devicePixelRatio, resize: window.__brigadierResize, x: scrollX, y: scrollY, frames: [] };
        const plain = (rect) => ({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
        for (const element of each(document)) {
          if (element.localName === "iframe") {
            let origin = location.origin;
            try {
              if (element.getAttribute("src")) origin = new URL(element.src).origin;
            } catch { /* The page's own, then. */ }
            answer.frames.push({ origin: origin === "null" ? location.origin : origin, rect: plain(element.getBoundingClientRect()) });
          }
          // A card's number and code are kept out of pictures as a password is; its name and expiry aren't secret.
          if (!isPassword(element) && !isCardSecret(element)) continue;
          const value = element.isContentEditable ? element.innerText : element.value;
          if (value) answer.values.push(value);
          // Skip hidden/off-tile fixed elements (e.g. shotMarks visibility:hidden on tiles 2+) so they don't stamp phantom boxes.
          if (getComputedStyle(element).visibility === "hidden") continue;
          for (const rect of element.getClientRects()) answer.fields.push(plain(rect));
        }
        return answer;
      }
      case "press": return still(press, pressStop);
      case "hover": return still(hover);
      case "scroll": return scroll();
      case "upload": return upload();
      // The field the files go into, told to the shell by an event whose name only it knows.
      case "fileField": {
        const found = target();
        if (found.error) return found;
        if (labelOf(found.element) !== op.label) return { error: `${op.target} became another control, so no file was given to it. Read the page again.` };
        const { field, error } = fileField(found.element);
        if (error) return { error };
        watchEffect();
        field.dispatchEvent(new CustomEvent(op.event, { bubbles: true, composed: true }));
        return { done: true };
      }
      case "pictured": pictured(); return { done: true };
      case "watchEffect": watchEffect(); return true;
      // After an action: until the page is quiet, with more time for effects that haven't started yet.
      case "quiet": return new Promise((done) => {
        const effect = window.__brigadierEffect;
        const delay = effect && !effect.changed() ? Math.max(op.ms, op.startUntil - Date.now()) : op.ms;
        effect?.stop();
        const end = () => {
          observer.disconnect();
          if (delay > op.ms) for (const event of EFFECT_EVENTS) document.removeEventListener(event, changed, true);
          clearTimeout(timer);
          clearTimeout(cap);
          done({ done: true });
        };
        const changed = () => { clearTimeout(timer); timer = setTimeout(end, op.ms); };
        const observer = new MutationObserver(changed);
        observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        if (delay > op.ms) for (const event of EFFECT_EVENTS) document.addEventListener(event, changed, true);
        let timer = setTimeout(end, delay);
        const cap = setTimeout(end, op.most);
      });
      // After a wheel: till its scroll ends, or nothing scrolled over two frames, `most` at the latest.
      case "scrolled": return new Promise((done) => {
        let calm = 0;
        let moved = false;
        const end = () => {
          removeEventListener("scroll", heard, true);
          removeEventListener("scrollend", end, true);
          clearTimeout(cap);
          calm = -1;
          done({ done: true });
        };
        const heard = () => { moved = true; };
        addEventListener("scroll", heard, true);
        addEventListener("scrollend", end, true);
        const cap = setTimeout(end, op.most);
        const tick = () => {
          if (calm < 0) return;
          calm = moved ? 0 : calm + 1;
          moved = false;
          if (calm >= 2) end();
          else frame(50).then(tick);
        };
        frame(50).then(tick);
      });
      // What a picture takes, in the document's CSS pixels: a control's box, else the whole page; and the scroll, for the box's fields.
      case "area": {
        const found = op.target === undefined ? null : target();
        if (found?.error) return found;
        const box = found ? found.element.getBoundingClientRect() : {
          left: -scrollX, top: -scrollY,
          width: Math.max(innerWidth, document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0),
          height: Math.max(innerHeight, document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
        };
        return {
          x: box.left + scrollX, y: box.top + scrollY, width: box.width, height: box.height, scale: devicePixelRatio,
          viewport: { width: innerWidth, height: innerHeight }, scrolled: { x: scrollX, y: scrollY },
          framed: Boolean(found?.element.matches("iframe, frame, :has(iframe, frame)")),
        };
      }
      // Before the pointer moves in a frame, and after: whether it came to `at`, a moment later at the latest.
      case "aim":
        if (!window.__brigadierAim) {
          const aim = (window.__brigadierAim = {});
          addEventListener("pointermove", (event) => { if (event.isTrusted) aim.at = { x: event.clientX, y: event.clientY }; }, true);
        }
        window.__brigadierAim.at = null;
        return true;
      case "aimed": return new Promise((done) => {
        const check = (left) => {
          const came = window.__brigadierAim?.at;
          if (came || !left) done(Boolean(came) && Math.abs(came.x - op.at.x) <= 1 && Math.abs(came.y - op.at.y) <= 1);
          else setTimeout(check, 20, left - 1);
        };
        check(5);
      });
      case "frameBox": return frameBox(op.element);
      case "frameAt": return frameAt(op.element);
      case "frameFocused": return deepFocused() === op.element;
      case "filled": return filledKind(document);
      case "evalAnswer": return evalAnswer(op.value);
      case "describe": return describe(op.element);
      case "void":
        window.__brigadierRefs = undefined;
        window.__brigadierPictured?.end();
        return { done: true };
      case "insert": {
        // The page's own editing, which needs no window focus: a debugger's insertText is routed by the window's.
        const found = target();
        if (found.error) return found;
        const { element } = found;
        // Looked at again right before: the page may have made it one, or moved the focus to one.
        const focused = deepFocused();
        if (handsOff(element, focused)) return { error: HANDS_OFF };
        const sentAt = Date.now();
        if (element.isContentEditable) document.getSelection()?.selectAllChildren(element);
        else element.select?.();
        const inserted = op.text === "" ? document.execCommand("delete", false) : document.execCommand("insertText", false, op.text);
        if (!inserted) {
          setValue(element, op.text);
          element.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: op.text === "" ? "deleteContentBackward" : "insertText", data: op.text }));
          element.dispatchEvent(new Event("change", { bubbles: true }));
        }
        // The edit itself and its synchronous updates are already in place. Watch for the work it scheduled next.
        watchEffect();
        return { done: true, sentAt };
      }
      case "secretFill": {
        // Privileged main-process fill by reference: allowed into password fields, never returns the value.
        // Asked here too: the frame may have gone to another page since main looked.
        if (!op.origins.includes(self.origin)) return { error: "The page changed before the fill." };
        const shows = (e) => {
          const r = e.getBoundingClientRect();
          const s = getComputedStyle(e);
          // An own aria-hidden box is a decoy for password managers, as name-first pages keep.
          return e.getAttribute("aria-hidden") !== "true" && r.width >= 6 && r.height >= 6 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0;
        };
        const findInput = (want) => {
          if (op.target && want !== "username") {
            const found = target();
            if (!found.error && (op.field !== "both" || isPassword(found.element))) return found.element;
          }
          const inputs = [...each(document)].filter((e) => e.localName === "input" && !e.disabled && !e.readOnly && shows(e));
          if (want === "password") return inputs.find((e) => isPassword(e)) ?? null;
          if (want === "username") {
            const passIdx = inputs.findIndex((e) => isPassword(e));
            const texts = (passIdx > 0 ? inputs.slice(0, passIdx).reverse() : inputs).filter((e) => ["email", "text", "tel", ""].includes(e.type) && !isPassword(e));
            // With no password box after it, only a box that says it takes a name: never a page's search.
            const named = texts.find((e) => /\busername\b/.test(e.autocomplete)) ?? texts.find((e) => e.type === "email" || /user|login|email|identifier|account/i.test(`${e.name} ${e.id}`));
            return passIdx > 0 ? texts[0] ?? null : named ?? (op.field === "username" ? texts[0] : null) ?? null;
          }
          return null;
        };
        /** The boxes a one-time code goes in: one for each digit, or one for all. */
        const codeBoxes = () => {
          const texts = [...each(document)].filter((e) => e.localName === "input" && !e.disabled && !e.readOnly && shows(e) && ["text", "tel", "number", "password"].includes(e.type));
          const single = texts.filter((e) => e.maxLength === 1);
          if (single.length === op.value.length) return single;
          const hint = (e) => [e.name, e.id, e.getAttribute("aria-label"), e.placeholder].join(" ").replace(/([a-z])([A-Z])/g, "$1 $2");
          const other = /zip|postal|post.?code|promo|coupon|discount|country|csrf|search/i;
          const named = (words) => texts.find((e) => words.test(hint(e)) && !other.test(hint(e)));
          const focused = deepFocused();
          const one = texts.find((e) => /\bone-time-code\b/.test(e.autocomplete))
            ?? named(/otp|mfa|2fa|two.?factor|one.?time|verif|auth\w*.?code|passcode/i)
            ?? named(/(^|[^a-z])(code|pin|token)([^a-z]|$)/i)
            ?? (texts.includes(focused) && focused.type !== "password" && !other.test(hint(focused)) && !/user|e-?mail|login|account/i.test(hint(focused)) && !texts.some(isPassword) ? focused : null);
          return one ? [one] : [];
        };
        const fillOne = (el, text) => {
          el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
          el.focus();
          if (el.isContentEditable) document.getSelection()?.selectAllChildren(el);
          else el.select?.();
          if (!document.execCommand("insertText", false, text)) {
            setValue(el, text);
            el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }
        };
        const sentAt = Date.now();
        let filled = false;
        if (op.field === "totp") {
          const boxes = codeBoxes();
          if (!op.value || !boxes.length) return { error: "Could not find a one-time code field on this page." };
          if (boxes.length === 1) fillOne(boxes[0], op.value);
          else boxes.forEach((box, at) => fillOne(box, op.value[at]));
          watchEffect();
          return { done: true, sentAt };
        }
        // Looked for before the username goes in, so a page without one is left alone unless it's a name-first step.
        const noPassword = op.field === "both" && op.value && !findInput("password");
        if (noPassword && !op.nameStep) return { error: "Could not find a password or secret field on this page." };
        if ((op.field === "username" || op.field === "both") && op.username) {
          const userEl = op.field === "username" && op.target ? (() => { const f = target(); return f.error ? null : f.element; })() : findInput("username");
          if (userEl) { fillOne(userEl, op.username); filled = true; }
          else if (op.field === "username" || noPassword) return { error: "Could not find a username field on this page." };
        }
        if (noPassword) {
          if (!filled) return { error: "Could not find a password or secret field on this page." };
          watchEffect();
          return { done: true, partial: "username", sentAt };
        }
        if ((op.field === "password" || op.field === "both") && op.value) {
          const passEl = findInput("password");
          if (!passEl) return { error: "Could not find a password or secret field on this page." };
          fillOne(passEl, op.value);
          filled = true;
        }
        if (!filled) return { error: "Nothing to fill on this page." };
        watchEffect();
        return { done: true, sentAt };
      }
      case "place": {
        const found = target();
        if (found.error) return found;
        if (op.typing) {
          const focused = deepFocused();
          if (handsOff(found.element, focused)) return { error: HANDS_OFF };
          if (!focused || !within(found.element, focused)) return { error: `The page moved the focus away from ${op.target}, so nothing was typed. Read it again.` };
          return typeAsk(found.element) ?? { done: true };
        }
        // The control may have become another under the pointer: it's asked about again, as it is now.
        const stop = clickStop(found.element);
        const at = () => placeOf(found.element) ?? later(`${op.target} has no place to click now.`, "it to show");
        if (!op.drag || stop?.error) return stop ?? at();
        // An end of a drag asks only where it can be reached, and is named for the other end's card.
        const place = at();
        return place.error ? place : stop ?? { ...place, what: labelOf(found.element), url: op.address ?? location.href };
      }
      default: return { error: `unknown op ${op.kind}` };
    }
  } catch (error) {
    return refused(error);
  }
}
