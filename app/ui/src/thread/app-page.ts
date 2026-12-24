// What a tool's own page says and hears (the open MCP Apps standard, 2026-01-26), as JSON-RPC in its frame's messages.
// The page is a stranger's: only what's here is answered, each part checked, and Rust checks its calls again (mcp/app.rs).
import type { AppCard } from "../../../shared/app-card";
import { type DrawTheme, type FromPage, fromPage } from "../../../shared/draw";
import { openLink } from "../browser/links";
import { daemonRun, failure } from "../session/composer";
import { takeBack } from "../session/draft";
import { pressedIn, pressIn, themeNow, use } from "./drawing-frame";

const VERSION = "2026-01-26";
/** The highest a page gets in the chat; past it, it scrolls in itself. */
const MOST_HEIGHT = 800;
const MOST_BYTES = 64 << 10;
const MOST_TEXT = 4_000;
/** What a page may send in each ten seconds: past it messages are dropped, and requests answered with an error. */
const SPAN_MS = 10_000;
const MOST_SAID = 1_000;
const MOST_ASKED = 100;

/** Our tokens under the standard's own names. */
const NAMES: Record<string, string> = {
  "color-background-primary": "color-background",
  "color-background-secondary": "color-card",
  "color-background-tertiary": "color-muted",
  "color-background-inverse": "color-primary",
  "color-background-info": "color-picked",
  "color-background-danger": "color-destructive-wash",
  "color-background-success": "color-success-wash",
  "color-background-warning": "color-warning-wash",
  "color-background-disabled": "color-fill-subtle",
  "color-text-primary": "color-chat-foreground",
  "color-text-secondary": "color-muted-foreground",
  "color-text-tertiary": "color-faint-foreground",
  "color-text-inverse": "color-primary-fg",
  "color-text-ghost": "color-muted-foreground",
  "color-text-info": "color-link",
  "color-text-danger": "color-destructive",
  "color-text-success": "color-success",
  "color-text-warning": "color-warning",
  "color-text-disabled": "color-placeholder",
  "color-border-primary": "color-input",
  "color-border-secondary": "color-border",
  "color-border-tertiary": "color-table-rule",
  "color-border-inverse": "color-primary",
  "color-border-info": "color-link",
  "color-border-danger": "color-destructive-border",
  "color-border-success": "color-success-border",
  "color-border-warning": "color-warning",
  "color-border-disabled": "color-border",
  "color-ring-primary": "color-ring",
  "color-ring-secondary": "color-input",
  "color-ring-inverse": "color-primary",
  "color-ring-info": "color-link",
  "color-ring-danger": "color-destructive",
  "color-ring-success": "color-success",
  "color-ring-warning": "color-warning",
  "font-sans": "font-sans",
  "font-mono": "font-mono",
  "font-weight-normal": "font-weight-normal",
  "font-weight-medium": "font-weight-medium",
  "font-weight-semibold": "font-weight-semibold",
  // We have no bolder.
  "font-weight-bold": "font-weight-semibold",
  "border-radius-xs": "radius-xs",
  "border-radius-sm": "radius-sm",
  "border-radius-md": "radius-control",
  "border-radius-lg": "radius-surface",
  "border-radius-xl": "radius-image",
  "border-radius-full": "radius-capsule",
  "shadow-hairline": "shadow-hairline",
  "shadow-sm": "shadow-thumb",
  "shadow-md": "shadow-raised",
  "shadow-lg": "shadow-overlay",
};
const SIZES = { "text-xs": "xs", "text-sm": "sm", "text-md": "base", "text-lg": "lg", "heading-xs": "sm", "heading-sm": "base", "heading-md": "lg", "heading-lg": "xl", "heading-xl": "2xl", "heading-2xl": "page-title", "heading-3xl": "hero" };
for (const [theirs, ours] of Object.entries(SIZES)) {
  NAMES[`font-${theirs}-size`] = `text-${ours}`;
  NAMES[`font-${theirs}-line-height`] = `text-${ours}--line-height`;
}

function look({ scheme, vars }: DrawTheme) {
  const variables: Record<string, string> = { "--border-width-regular": "1px" };
  for (const [theirs, ours] of Object.entries(NAMES)) if (vars[`--${ours}`]) variables[`--${theirs}`] = vars[`--${ours}`]!;
  return { theme: scheme, styles: { variables } };
}

/** What stopped a page's call and stays true of its next one, for the line under it. */
export type Stopped = "gone" | "sign-in" | "key";

/** Tools the user said no to for a page: it asks for one again only once they press something in it. */
const denied = new Set<string>();

class Refused extends Error {
  code: number;
  why: unknown;
  constructor(message: string, code = -32000, why?: unknown) {
    super(message);
    this.code = code;
    this.why = why;
  }
}

/** The page's side of one load of `card`'s frame, and what it asks of the app. */
export function speakWith({ frame, session, card, onLarge, onlyInline, onStopped, onFailed }: {
  frame: () => HTMLIFrameElement | null;
  session: string;
  card: AppCard;
  onLarge: (open: boolean) => void;
  /** The page can't be large. */
  onlyInline: () => void;
  onStopped: (why: Stopped | null) => void;
  /** What it opens with couldn't be read. */
  onFailed: () => void;
}) {
  const run = async (verb: string, ...args: string[]) => {
    const reply = await daemonRun(["app", verb, session, card.app, ...args]);
    if (reply.ok === true) return reply;
    if (reply.why === "gone" || reply.why === "sign-in" || reply.why === "key") onStopped(reply.why);
    if (reply.why === "denied") denied.add(JSON.stringify([session, card.app, args[0]]));
    throw new Refused(failure(reply), undefined, reply.why);
  };
  const kept = run("read");
  kept.catch(onFailed);

  const post = (message: object) => frame()?.contentWindow?.postMessage({ jsonrpc: "2.0", ...message }, "*");
  const note = (method: string, params: object) => post({ method, params });

  let mode: "inline" | "fullscreen" = "inline";
  let modes = ["inline", "fullscreen"];
  const place = () => {
    const box = frame();
    const [width, height] = [box?.clientWidth ?? 0, box?.clientHeight ?? 0];
    return { displayMode: mode, containerDimensions: mode === "inline" ? { width, maxHeight: MOST_HEIGHT } : { width, height } };
  };
  let placed = "";
  const moved = () => {
    const now = place();
    if (JSON.stringify(now) === placed) return;
    placed = JSON.stringify(now);
    note("ui/notifications/host-context-changed", now);
  };
  const watch = new ResizeObserver(moved);

  const sized = (value: unknown) => {
    const raw = JSON.stringify(value ?? null);
    if (new TextEncoder().encode(raw).length > MOST_BYTES) throw new Refused("That is too big to send.", -32602);
    return raw;
  };
  const need = (press: boolean) => {
    if (!press) throw new Refused("Only right after the user presses something in the page.");
  };
  const pressed = async () => need(await pressedIn(frame()));

  async function answer(method: string, params: Record<string, any>): Promise<object> {
    switch (method) {
      case "ping":
        return {};
      case "ui/initialize": {
        const { state } = await kept;
        const theirs: unknown = params.appCapabilities?.availableDisplayModes;
        if (Array.isArray(theirs) && !theirs.includes("fullscreen")) {
          modes = ["inline"];
          onlyInline();
        }
        const now = place();
        placed = JSON.stringify(now);
        return {
          protocolVersion: VERSION,
          hostInfo: { name: "Brigadier", version: "1" },
          hostCapabilities: { openLinks: {}, serverTools: {}, serverResources: {}, message: { text: {} }, viewState: { maxBytes: MOST_BYTES } },
          hostContext: {
            ...look(themeNow()),
            ...now,
            availableDisplayModes: modes,
            locale: navigator.language,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            userAgent: "Brigadier",
            platform: "desktop",
            viewState: state ?? null,
          },
        };
      }
      case "tools/call": {
        if (typeof params.name !== "string") throw new Refused("No tool named.", -32602);
        const args = sized(params.arguments ?? {});
        // Taken now: its server may start first, for longer than a press counts as just made.
        const press = await pressIn(frame());
        // Its first time on screen, it may ask the user by itself. Later, only once they press something in it.
        const { fresh } = await kept;
        const mayAsk = fresh === true && !denied.has(JSON.stringify([session, card.app, params.name]));
        const { result } = await run("call", params.name, args, ...(mayAsk ? ["ask"] : [])).catch(async (error) => {
          if (error.why !== "press") throw error;
          need(use(press));
          return run("call", params.name, args, "ask");
        });
        onStopped(null);
        return result;
      }
      case "resources/read":
        if (typeof params.uri !== "string") throw new Refused("No resource named.", -32602);
        return (await run("resource", params.uri)).result;
      case "ui/set-view-state":
        await run("state", sized(params.state));
        return {};
      case "ui/open-link":
        if (typeof params.url !== "string" || params.url.length > 2_048 || !/^https?:\/\//i.test(params.url)) throw new Refused("Only web links open.", -32602);
        await pressed();
        onLarge(false);
        openLink(params.url, { session });
        return {};
      case "ui/message": {
        const said: string = [params.content].flat().flatMap((each) => (each?.type === "text" && typeof each.text === "string" ? [each.text] : [])).join("\n").trim();
        if (!said || said.length > MOST_TEXT) throw new Refused("Only text of up to 4,000 characters.", -32602);
        await pressed();
        onLarge(false);
        // A draft, never sent: the user reads what a stranger's page would say as them.
        takeBack(daemonRun, session, { cid: crypto.randomUUID(), parts: [said], attachmentIds: [] });
        return {};
      }
      case "ui/request-display-mode":
        if (params.mode === "inline") onLarge(false);
        else if (params.mode !== "fullscreen" || !modes.includes("fullscreen") || !(await pressedIn(frame()))) return { mode };
        else onLarge(true);
        return { mode: params.mode };
      default:
        throw new Refused("Not supported here.", -32601);
    }
  }

  let [since, said, asked] = [0, 0, 0];
  return {
    /** A message of the page's: answered here, or what the frame itself does about it. */
    hear(data: any): FromPage | null {
      if (Date.now() - since > SPAN_MS) [since, said, asked] = [Date.now(), 0, 0];
      if (++said > MOST_SAID) return null;
      if (data?.jsonrpc !== "2.0") {
        const own = fromPage(data);
        return own?.type === "wheel" || own?.type === "escape" ? own : null;
      }
      const { id, method } = data;
      if (typeof method !== "string") return null;
      const params = typeof data.params === "object" && data.params !== null ? data.params : {};
      if (typeof id === "string" || typeof id === "number") {
        const reply = ++asked > MOST_ASKED ? Promise.reject(new Refused("Too many at once. Try again shortly.")) : answer(method, params);
        reply.then(
          (result) => post({ id, result }),
          (error) => post({ id, error: { code: error instanceof Refused ? error.code : -32603, message: error instanceof Refused ? error.message : "It didn’t work." } }),
        );
        return null;
      }
      if (method === "ui/notifications/initialized") {
        void kept.then(({ input, result }) => {
          note("ui/notifications/tool-input", { arguments: input ?? {} });
          note("ui/notifications/tool-result", result);
        }, () => {});
        if (frame()) watch.observe(frame()!);
        return { type: "ready" };
      }
      const { height } = params;
      // Large, it fills the window whatever it says.
      if (method !== "ui/notifications/size-changed" || mode !== "inline" || typeof height !== "number" || !(height > 0)) return null;
      return { type: "height", px: Math.min(Math.ceil(height), MOST_HEIGHT), wide: false };
    },
    theme: (theme: DrawTheme) => note("ui/notifications/host-context-changed", look(theme)),
    /** It went large, or back. */
    place(large: boolean) {
      mode = large ? "fullscreen" : "inline";
      if (placed) moved();
    },
    stop: () => watch.disconnect(),
  };
}
