import { redact, type FrameRect, type Snapshot } from "../../../shared/feedback";
import { HOME, TAB_KINDS, tabsOf } from "../shell/tab-store";
export type { Snapshot } from "../../../shared/feedback";
export type Action = { at: number; name: string };
const recent: Action[] = [];
const controls = 'button,[role="button"],[role="tab"],[role="menuitem"],[role="option"],a,input,textarea,select,[aria-label]';
const nameOf = (el: Element) =>
  redact(el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || el.tagName.toLowerCase())
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 100);
document.addEventListener(
  "click",
  (e) => {
    if (!(e.target instanceof Element) || e.target.closest("[data-feedback]")) return;
    const el = e.target.closest(controls);
    if (!el || el.matches("input,textarea") || nameOf(el).toLowerCase() === "send feedback") return;
    recent.push({ at: Date.now(), name: nameOf(el) });
    if (recent.length > 8) recent.shift();
  },
  true,
);
export function locationNow() {
  const route = location.hash.slice(1);
  const session = /^thread\/([\w-]+)$/.exec(route)?.[1];
  const tabs = tabsOf(session || HOME);
  const tab = tabs.tabs.find((t) => t.id === tabs.active);
  const where = [route || "Home", tab && TAB_KINDS[tab.kind].name].filter(Boolean).join(" › ");
  return {
    session,
    where: redact(where),
    actions: recent.filter((a) => Date.now() - a.at < 600_000),
    error: redact(
      [...document.querySelectorAll('[role="alert"]')]
        .filter((el) => el.getBoundingClientRect().width)
        .map((el) => el.textContent?.trim())
        .filter(Boolean)
        .join("\n")
        .slice(0, 1200),
    ),
  };
}
export async function loadImage(src: string) {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}
const rect = (r: DOMRect): FrameRect => ({ x: r.x, y: r.y, width: r.width, height: r.height });
export async function snapshot(): Promise<Snapshot> {
  if (!window.brigadier?.feedbackScreenshot) throw new Error("Window capture is available in the desktop app.");
  const width = innerWidth,
    height = innerHeight;
  const targets = [...document.querySelectorAll(controls)]
    .map((el) => ({ ...rect(el.getBoundingClientRect()), name: nameOf(el) }))
    .filter((r) => r.width && r.height && r.x + r.width > 0 && r.x < width && r.y + r.height > 0 && r.y < height);
  const privateRects = [...document.querySelectorAll("input,textarea,[contenteditable=true],iframe,webview,canvas,video,img,[data-private]")].map((el) =>
    rect(el.getBoundingClientRect()),
  );
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const value = walker.currentNode.textContent || "";
    if (redact(value) === value) continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    privateRects.push(...[...range.getClientRects()].map(rect));
  }
  const original = await loadImage(await window.brigadier.feedbackScreenshot());
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(original, 0, 0, width, height);
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--color-background").trim();
  for (const r of privateRects) ctx.fillRect(Math.floor(r.x) - 2, Math.floor(r.y) - 2, Math.ceil(r.width) + 4, Math.ceil(r.height) + 4);
  return { image: canvas.toDataURL("image/png"), width, height, targets };
}
