// On a Mac the system draws the app's menus. A menu still renders in the page, unseen, so its rows keep their
// handlers: this reads them into the system's menu (main's pageMenu.ts) and clicks the row that was picked.
// The system shuts its menu on every pick and can't show a field or a row that changes while open: those stay
// drawn in the page (a popover, or a menu with `native={false}`).

export type NativeRow = {
  id?: number;
  separator?: true;
  header?: true;
  label?: string;
  sublabel?: string;
  accelerator?: string;
  enabled?: boolean;
  checked?: boolean;
  icon?: string;
  template?: boolean;
  submenu?: NativeRow[];
};

export const NATIVE_MENUS = window.brigadier?.platform === "darwin" && Boolean(window.brigadier.popupMenu);

const ROW = '[role^="menuitem"]';
const LABEL = '[data-slot="dropdown-menu-label"]';
const HINT = '[data-slot="dropdown-menu-shortcut"], [data-slot="menu-row-hint"]';
const DETAIL = '[data-slot="menu-row-detail"]';
// A check, a dot or a sub-menu's chevron: the system draws its own.
const MARK = '[data-slot="menu-mark"]';
// Rows still being read: a menu waits for them, a sub-menu is shown once it has them.
const BUSY = '[aria-busy="true"]';
const ICON_PX = 32;

const frame = () => new Promise((done) => requestAnimationFrame(done));

/** A row's words, without what goes beside or under them. */
function words(within: Element): string {
  const texts = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
  const found: string[] = [];
  while (texts.nextNode()) {
    const text = texts.currentNode.textContent?.trim();
    if (text && !texts.currentNode.parentElement?.closest(`${HINT}, ${DETAIL}, ${MARK}`)) found.push(text);
  }
  return found.join(" ");
}

const MODS: Record<string, string> = { "⌃": "Ctrl", "⌥": "Alt", "⇧": "Shift", "⌘": "Cmd" };
const GLYPHS: Record<string, string> = { "↑": "Up", "↓": "Down", "←": "Left", "→": "Right", "⏎": "Enter", "⌫": "Backspace" };

/** A press as shortcuts.ts writes it ("⇧⌘A"), back as the accelerator the system shows beside a row; other words aren't one. */
function accelerator(hint: string): string | undefined {
  const [, mods = "", key = ""] = /^([⌃⌥⇧⌘]*)(.+)$/u.exec(hint) ?? [];
  const named = GLYPHS[key] ?? key;
  if ((!mods && named === key) || !/^(.|Up|Down|Left|Right|Enter|Backspace|Esc|Tab|Space|Delete|F\d+)$/u.test(named)) return undefined;
  return [...[...mods].map((mod) => MODS[mod]), named].join("+");
}

/** A row's icon as a PNG at twice its size. One drawn in the text's colour alone is a template, which the system tints. */
async function icon(row: Element): Promise<Pick<NativeRow, "icon" | "template">> {
  const drawn = [...row.querySelectorAll<SVGSVGElement | HTMLImageElement>("svg, img")].find((each) => !each.closest(`${HINT}, ${MARK}`));
  if (!drawn) return {};
  try {
    const image = new Image();
    let template = false;
    if (drawn instanceof SVGSVGElement) {
      const copy = drawn.cloneNode(true) as SVGSVGElement;
      copy.setAttribute("width", String(ICON_PX));
      copy.setAttribute("height", String(ICON_PX));
      template = !/(fill|stroke)="(?!currentColor|none)/.test(drawn.outerHTML) && !/\btext-/.test(drawn.getAttribute("class") ?? "");
      copy.setAttribute("color", getComputedStyle(template ? row : drawn).color);
      image.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
    } else image.src = drawn.currentSrc;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = ICON_PX;
    canvas.getContext("2d")!.drawImage(image, 0, 0, ICON_PX, ICON_PX);
    return { icon: canvas.toDataURL(), template };
  } catch {
    // A picture from another site can't be read back: the row goes without.
    return {};
  }
}

async function row(item: HTMLElement, rows: HTMLElement[]): Promise<NativeRow> {
  const hint = item.querySelector(HINT)?.textContent?.trim();
  const keys = hint ? accelerator(hint) : undefined;
  const sub = item.getAttribute("aria-haspopup") === "menu" ? document.getElementById(item.getAttribute("aria-controls") ?? "") : null;
  const whole = sub !== null && !sub.querySelector(BUSY);
  return {
    // A sub-menu not whole yet is a plain row: its pick opens it (popNative).
    ...(whole ? { submenu: await read(sub, rows) } : { id: rows.push(item) - 1 }),
    label: [words(item), !keys && hint].filter(Boolean).join("   "),
    sublabel: item.querySelector(DETAIL)?.textContent?.trim(),
    accelerator: keys,
    enabled: !item.hasAttribute("data-disabled"),
    checked: item.getAttribute("aria-checked") === "true",
    ...(await icon(item)),
  };
}

/** A popup's rows in order; `rows` collects the ones that can be picked, a row's id its place there. */
async function read(popup: Element, rows: HTMLElement[]): Promise<NativeRow[]> {
  const found: NativeRow[] = [];
  const walk = async (within: Element) => {
    for (const part of within.children) {
      // The theme hides a separator with no rows on one side.
      if (getComputedStyle(part).display === "none") continue;
      if (part.matches('[role="separator"]')) found.push({ separator: true });
      else if (part.matches(LABEL)) found.push({ header: true, label: words(part) });
      else if (part.matches(ROW)) found.push(await row(part as HTMLElement, rows));
      else if (part.querySelector(`${ROW}, ${LABEL}, [role="separator"]`)) await walk(part);
      // Words that are no row (an error's line): shown, not pickable.
      else if (words(part)) found.push({ label: words(part), enabled: false });
    }
  };
  await walk(popup);
  return found;
}

/** Resolves once `popup` has no row still being read. */
function settled(popup: Element): Promise<void> {
  return new Promise((done) => {
    const watch = new MutationObserver(() => check());
    const check = () => {
      if (popup.isConnected && popup.querySelector(BUSY)) return;
      watch.disconnect();
      done();
    };
    watch.observe(popup, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-busy"] });
    check();
  });
}

// The popup the system's menu is up for.
let shown: HTMLElement | null = null;

/**
 * Shows `popup`'s rows as the system's menu where the page placed it, then clicks the picked row and shuts the
 * page's menu (`root`, when `popup` is a sub-menu of it).
 */
async function popNative(popup: HTMLElement, root = popup, at?: { x: number; y: number }): Promise<void> {
  shown = popup;
  // Two frames: the page has placed the menu and its sub-menus are in.
  await frame();
  await frame();
  await settled(popup);
  if (!popup.isConnected || shown !== popup) return;
  const place = at ?? popup.parentElement!.getBoundingClientRect();
  const rows: HTMLElement[] = [];
  const picked = await window.brigadier!.popupMenu!(await read(popup, rows), place.x, place.y);
  if (shown !== popup) return;
  shown = null;
  const row = picked === null ? undefined : rows[picked];
  row?.click();
  await frame();
  await frame();
  // A sub-menu that wasn't whole: the click opened it in the page, and it shows once it is.
  const sub = row?.getAttribute("aria-haspopup") === "menu" ? document.getElementById(row.getAttribute("aria-controls") ?? "") : null;
  if (sub) return popNative(sub, root, place);
  // A row that keeps its menu open, or no pick: Escape shuts one level at a time.
  for (let level = 0; level < 4 && root.isConnected && root.hasAttribute("data-open"); level++) {
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await frame();
  }
}

/** The ref of a popup the system is to draw: up as it mounts, and down with it should the page shut it first. */
export function nativeMenu(popup: HTMLElement | null): void {
  if (popup) void popNative(popup);
  else
    queueMicrotask(() => {
      if (!shown || shown.isConnected) return;
      shown = null;
      window.brigadier?.closeMenu?.();
    });
}
