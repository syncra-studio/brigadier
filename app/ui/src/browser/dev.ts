import { store } from "../onboarding/api";
import { type BrowserBounds, guestOf } from "./layer";

/**
 * The developer tools of each Browser tab: DevTools docked beside or below the page, the element picker and device
 * sizes (main's browser/browserDevtools.ts), and whether Pick is on (pick.ts). Each is on only while the user has it on.
 */

export type DeviceSize = {
  name: string;
  width: number;
  height: number;
  pixelRatio: number;
  userAgent: string | null;
};

/** This browser's own Chromium version, so a Pixel's user agent claims the engine really running. */
function chromiumVersion(): string {
  const found = /Chrome\/([\d.]+)/.exec(navigator.userAgent);
  return found?.[1]?.replace(/\.\d+\.\d+\.\d+$/, ".0.0.0") ?? "130.0.0.0";
}

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const PIXEL = `Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromiumVersion()} Mobile Safari/537.36`;

/** The sizes offered, a named device each; the width and height fields take any other. */
export const DEVICE_SIZES: readonly DeviceSize[] = [
  { name: "iPhone SE", width: 375, height: 667, pixelRatio: 2, userAgent: IPHONE },
  { name: "iPhone 16", width: 393, height: 852, pixelRatio: 3, userAgent: IPHONE },
  { name: "iPhone 16 Pro Max", width: 440, height: 956, pixelRatio: 3, userAgent: IPHONE },
  { name: "Pixel 9", width: 412, height: 923, pixelRatio: 2.625, userAgent: PIXEL },
  { name: "iPad Mini", width: 768, height: 1024, pixelRatio: 2, userAgent: IPAD },
  { name: "iPad Pro 12.9\"", width: 1024, height: 1366, pixelRatio: 2, userAgent: IPAD },
  { name: "Laptop", width: 1366, height: 768, pixelRatio: 1, userAgent: null },
  { name: "Laptop, large", width: 1440, height: 900, pixelRatio: 2, userAgent: null },
  { name: "Desktop", width: 1920, height: 1080, pixelRatio: 1, userAgent: null },
];

export const CUSTOM_SIZE = "Custom";

/** A named size, as `brigadier browser resize` gives it. */
export const deviceByName = (name: string): DeviceSize | undefined => DEVICE_SIZES.find((each) => each.name === name);

/** Any other size: a phone's or tablet's pixel ratio up to 768 wide, and the browser's own user agent, so no reload. */
export const customDevice = (width: number, height: number): DeviceSize => ({ name: CUSTOM_SIZE, width, height, pixelRatio: width <= 768 ? 2 : 1, userAgent: null });

export type PickedElement = {
  url: string;
  selector: string;
  tag: string;
  attrs: Record<string, string>;
  text: string;
  password: boolean;
  component: string | null;
  source?: string | null;
  rect: { x: number; y: number; width: number; height: number };
  styles: Record<string, string>;
  /** Where it sits (main's describePicked): its ARIA role, a short path to it, the viewport, the page's theme. */
  role?: string | null;
  path?: string;
  viewport?: { width: number; height: number };
  theme?: "light" | "dark";
  /** Words the user had selected in it, and the nearest words around it. */
  selected?: string;
  nearby?: string;
  /** Its Storybook story, on a story's iframe. */
  story?: string | null;
  /** The page's own CSS rules that style it, the cascade's winners first: each one's selector and `file:line:column`. */
  rules?: { selector: string; source: string | null }[];
};

/** Pick's two ways: a note on an element or a box, or a live edit of an element's look and words. */
export type PickMode = "comment" | "design";

type DevDock = "right" | "bottom";

type TabDev = {
  devtools: boolean;
  dock: DevDock;
  /** DevTools' share of the tab's area along its dock. */
  share: number;
  /** Pick is on (pick.ts). */
  picking: boolean;
  mode: PickMode;
  /** Main's picker is on: until then, as the agent lets go, the layer neither covers the page nor asks it anything. */
  pickReady: boolean;
  device: DeviceSize | null;
  /** Fit scale currently applied to the emulated device viewport (1 when not scaled). */
  deviceScale: number;
};

const NONE: TabDev = { devtools: false, dock: "right", share: 0.42, picking: false, mode: "comment", pickReady: false, device: null, deviceScale: 1 };

const tabs = store<Record<string, TabDev>>({});

export const devOf = (id: string): TabDev => tabs.get()[id] ?? NONE;
export const useBrowserDev = (id: string): TabDev => tabs.use()[id] ?? NONE;

export function changeDev(id: string, change: Partial<TabDev>): void {
  tabs.set({ ...tabs.get(), [id]: { ...devOf(id), ...change } });
}

export function forgetDev(id: string): void {
  const all = tabs.get();
  if (!(id in all)) return;
  const { [id]: _gone, ...rest } = all;
  tabs.set(rest);
}

const devtools = <T>(op: string, id: string, args: Record<string, unknown> = {}) =>
  window.brigadierShell.devtools(op, { guest: guestOf(id), ...args }) as Promise<T>;

export const openDevTools = (id: string, bounds: BrowserBounds): Promise<void> => devtools("open", id, { bounds });
export const placeDevTools = (id: string, bounds: BrowserBounds | null): Promise<void> => devtools("place", id, { bounds });
export const closeDevTools = (id: string): Promise<void> => devtools("close", id);

/** Lays the tab's page out as `device`, shown at `scale` to fit; answers whether its user agent changed. */
export const applyDevice = (id: string, device: DeviceSize, scale: number): Promise<boolean> => devtools("device", id, { device: { ...device, scale } });
export const clearDevice = (id: string): Promise<boolean> => devtools("deviceClear", id);

/** The share of the tab's area a size can show in: 1 at most, so it is never enlarged. */
export function fitScale(device: Pick<DeviceSize, "width" | "height">, room: { width: number; height: number }): number {
  if (room.width <= 0 || room.height <= 0) return 1;
  return Math.min(1, room.width / device.width, room.height / device.height);
}

/** Where a tab behind the user's lies as `device`: whole in the window's corner, so a picture of it is all of it. */
export function hiddenDeviceBounds(device: DeviceSize): { scale: number; bounds: BrowserBounds } {
  const scale = fitScale(device, { width: window.innerWidth, height: window.innerHeight });
  return { scale, bounds: { x: 0, y: 0, width: Math.round(device.width * scale), height: Math.round(device.height * scale) } };
}

/** A picked element as the agent reads it in a message: what it is and where, never a value. */
export function elementText(picked: PickedElement): string {
  const attrs = Object.entries(picked.attrs).map(([name, value]) => `${name}="${value}"`).join(" ");
  const { rect, viewport } = picked;
  const at = `(${[rect.x, rect.y, rect.width, rect.height].map(Math.round).join(", ")})`;
  const rows = [
    `The element I picked on ${picked.url}:`,
    picked.role ? `- role: ${picked.role}` : "",
    `- selector: ${picked.selector}`,
    picked.path ? `- DOM path: ${picked.path}` : "",
    `- element: <${picked.tag}${attrs ? ` ${attrs}` : ""}>`,
    picked.password ? "- a password field" : "",
    picked.component || picked.source ? `- component: ${[picked.component, picked.source].filter(Boolean).join(" · ")}` : "",
    picked.story ? `- Storybook story: ${picked.story}` : "",
    picked.text ? `- text: ${picked.text}` : "",
    picked.selected ? `- selected text: ${picked.selected}` : "",
    picked.nearby ? `- nearby text: ${picked.nearby}` : "",
    viewport ? `- box: ${at} in a ${viewport.width}×${viewport.height} viewport, CSS pixels` : `- size: ${Math.round(rect.width)}×${Math.round(rect.height)}`,
    picked.theme ? `- page theme: ${picked.theme}` : "",
    `- styles: ${Object.entries(picked.styles).map(([name, value]) => `${name}: ${value}`).join("; ")}`,
    picked.rules?.length ? `- styled by:\n${picked.rules.map((rule) => `  - ${rule.selector}${rule.source ? ` (${rule.source})` : ""}`).join("\n")}` : "",
  ];
  return rows.filter(Boolean).join("\n");
}
