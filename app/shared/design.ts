// A mockup design's page and the app around it: what they say to each other. The page is drawn by an agent and never
// trusted: the app reads its messages through `pageMessage` alone, and draws its words as text only. The page's own side
// is the helper in design-helper.ts, for the desktop's frame and the phone's web view alike.

/** Bounds on what a page can throw at the app, far past any real design: none is a limit on what a user can ask for. */
export const LIMITS = {
  /** A design's height in CSS pixels. */
  height: 20_000,
  controls: 200,
  options: 200,
  label: 200,
  text: 2000,
  /** What a page keeps for itself, in characters. */
  state: 128 * 1024,
  /** One message, as JSON, and how many a frame may send in a second: a wheel's among them. */
  message: 256 * 1024,
  perSecond: 240,
} as const;

export type ControlValue = number | string | boolean;
/** A control's values by its id. */
export type ControlValues = Record<string, ControlValue>;
/** One live control a design offers. `id` is `<group>/<label>`, so a design shown again keeps its unsent values. */
export type DesignControl = { id: string; group: string; label: string } & (
  | { kind: "slider"; min: number; max: number; step: number; unit: string; value: number }
  | { kind: "color"; value: string }
  | { kind: "toggle"; value: boolean }
  | { kind: "select"; options: string[]; value: string }
);
export type DesignPin = { n: number; x: number; y: number };

/** What a page says, each `{ mockup: 1, … }`; points are CSS pixels from its top left. */
export type PageMessage =
  | { type: "ready"; h: number; controls: DesignControl[] }
  | { type: "size"; h: number }
  /** The answer to `spot`: what lies under it, a silent hint for the agent, never shown. */
  | { type: "at"; x: number; y: number; under: string }
  | { type: "wheel"; x: number; y: number; dx: number; dy: number; ctrl: boolean; meta: boolean }
  | { type: "focus" }
  /** What the user filled in and what the page keeps for itself, as text of the helper's own: the app gives it back as the
   *  frame's `name`, so a design that scrolled away, or opens side by side, is as they left it. */
  | { type: "state"; state: string }
  /** The page's script threw: before `ready` its picture takes its place and its agent is told, after it the page stays. */
  | { type: "error"; message: string }
  /** A link to a site was clicked: the app asks, then opens it in the browser. */
  | { type: "link"; url: string }
  | { type: "key"; key: "Escape" | "ArrowLeft" | "ArrowRight" };

/** What the app says to a page, each `{ mockup: 1, … }`. `values` holds only what the user changed; one left out is back at its start. */
export type AppMessage = { type: "values"; values: ControlValues } | { type: "pins"; pins: DesignPin[] } | { type: "spot"; x: number; y: number };

/** A design's address: its page, then in the hash its name and, for a picture, the user's values and pins. */
export function designUrl(page: string, name: string, values?: ControlValues, pins?: DesignPin[]): string {
  const hash = new URLSearchParams({ design: name });
  if (values && Object.keys(values).length) hash.set("values", JSON.stringify(values));
  if (pins?.length) hash.set("pins", JSON.stringify(pins));
  return `${page.split("#")[0]}#${hash}`;
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const label = (v: unknown): v is string => text(v, LIMITS.label) && v.trim() !== "";
const HEX = /^#[0-9a-f]{6}$/i;
const height = (h: number) => Math.min(Math.max(Math.round(h), 1), LIMITS.height);

function control(raw: unknown): DesignControl | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (!label(c.group) || !label(c.label)) return null;
  const base = { id: `${c.group}/${c.label}`, group: c.group, label: c.label };
  switch (c.kind) {
    case "slider":
      if (!num(c.min) || !num(c.max) || !num(c.step) || !num(c.value) || !text(c.unit, 8) || c.max <= c.min || c.step <= 0) return null;
      return { ...base, kind: "slider", min: c.min, max: c.max, step: c.step, unit: c.unit, value: Math.min(Math.max(c.value, c.min), c.max) };
    case "color":
      return text(c.value, 7) && HEX.test(c.value) ? { ...base, kind: "color", value: c.value } : null;
    case "toggle":
      return typeof c.value === "boolean" ? { ...base, kind: "toggle", value: c.value } : null;
    case "select": {
      const options = c.options;
      if (!Array.isArray(options) || !options.length || options.length > LIMITS.options || !options.every(label)) return null;
      return text(c.value, LIMITS.text) && options.includes(c.value) ? { ...base, kind: "select", options: [...options], value: c.value } : null;
    }
    default:
      return null;
  }
}

/** Whether a value fits its control: a slider's in range, a color's hex, a select's one of its options. */
export function fits(c: DesignControl, v: unknown): v is ControlValue {
  if (c.kind === "slider") return num(v) && v >= c.min && v <= c.max;
  if (c.kind === "toggle") return typeof v === "boolean";
  return c.kind === "color" ? text(v, 7) && HEX.test(v) : typeof v === "string" && c.options.includes(v);
}

/** A page's message once its shape and sizes are right, else null. The caller has checked that `event.source` is that
 *  frame's own window, and drops what comes faster than `LIMITS.perSecond`. */
export function pageMessage(raw: unknown): PageMessage | null {
  if (!raw || typeof raw !== "object" || (raw as { mockup?: unknown }).mockup !== 1) return null;
  const m = raw as Record<string, unknown>;
  switch (m.type) {
    case "ready": {
      if (!num(m.h) || !Array.isArray(m.controls) || m.controls.length > LIMITS.controls) return null;
      const byId = new Map<string, DesignControl>();
      for (const each of m.controls) {
        const c = control(each);
        if (c && !byId.has(c.id)) byId.set(c.id, c);
      }
      return { type: "ready", h: height(m.h), controls: [...byId.values()] };
    }
    case "size":
      return num(m.h) ? { type: "size", h: height(m.h) } : null;
    case "at":
      return num(m.x) && num(m.y) && text(m.under, LIMITS.text) ? { type: "at", x: m.x, y: m.y, under: m.under } : null;
    case "wheel":
      return num(m.x) && num(m.y) && num(m.dx) && num(m.dy) ? { type: "wheel", x: m.x, y: m.y, dx: m.dx, dy: m.dy, ctrl: m.ctrl === true, meta: m.meta === true } : null;
    case "focus":
      return { type: "focus" };
    case "state":
      return text(m.state, LIMITS.state) ? { type: "state", state: m.state } : null;
    case "error":
      return typeof m.message === "string" ? { type: "error", message: m.message.slice(0, LIMITS.text) } : null;
    case "link":
      return text(m.url, LIMITS.text) && /^https?:\/\//i.test(m.url) ? { type: "link", url: m.url } : null;
    case "key":
      return m.key === "Escape" || m.key === "ArrowLeft" || m.key === "ArrowRight" ? { type: "key", key: m.key } : null;
    default:
      return null;
  }
}
