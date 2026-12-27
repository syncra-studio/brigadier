// The mouse and keys an agent's verbs send into a page, as the debugger and the widget take them (browserAgent.ts).
import type { WebContents } from "electron";

import type { Into } from "./browserAgentFrames";

type Send = (method: string, params: object, session?: string) => Promise<unknown>;
/** How a click is made: once with the left button, unless it says else. */
export type Press = { count?: number; button?: "left" | "right"; modifiers?: string[] };

const MODIFIERS = ["alt", "control", "meta", "shift"];

export const mouse = (type: string, x: number, y: number, buttons: number, { count = 1, button = "left", modifiers = [] }: Press = {}) => ({
  type, x, y, buttons: buttons && button === "right" ? 2 : buttons,
  // A move with the button down is a drag only when it names the button (Blink's mouse_event_manager).
  button: type === "mouseMoved" && !buttons ? "none" : button,
  clickCount: type === "mouseMoved" ? 0 : count,
  modifiers: MODIFIERS.reduce((all, each, bit) => all | (modifiers.includes(each) ? 1 << bit : 0), 0),
});

/** When an agent last right-clicked in a guest: the page's own menu opens there, never the app's, which waits on the user (guestMenu.ts). */
const rightClicked = new Map<number, number>();
export const agentRightClicked = (guest: WebContents): boolean => Date.now() - (rightClicked.get(guest.id) ?? 0) < 2000;

/** A click where the pointer is; `pressing` hears of each press before it is sent. */
export async function clickHere(guest: WebContents, send: Send, into: Into, press: Press, pressing: () => void): Promise<void> {
  if (press.button === "right") rightClicked.set(guest.id, Date.now());
  for (let count = 1; count <= (press.count ?? 1); count++) {
    pressing();
    await send("Input.dispatchMouseEvent", mouse("mousePressed", into.x, into.y, 1, { ...press, count }), into.session);
    await send("Input.dispatchMouseEvent", mouse("mouseReleased", into.x, into.y, 0, { ...press, count }), into.session);
  }
}

const MOVES = 10;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Drags from one place to another. A page's own drag-and-drop would start the system's drag, with the user's pointer:
 * the debugger holds that back and gives what is dragged, which is dropped here by hand. Any other drag is moves.
 */
export async function dragTo(guest: WebContents, send: Send, from: Into, to: Into, pressing: () => void): Promise<void> {
  if (from.session !== to.session) throw new Error("The two places are in different frames, so nothing was dragged. Agents can only drag inside one frame: ask the user.");
  const { session } = from;
  let data: unknown;
  const heard = (_event: unknown, method: string, params: { data?: unknown }, of?: string) => {
    if (method === "Input.dragIntercepted" && (of || undefined) === session) data = params.data;
  };
  guest.debugger.on("message", heard);
  try {
    await send("Input.setInterceptDrags", { enabled: true }, session);
    pressing();
    await send("Input.dispatchMouseEvent", mouse("mousePressed", from.x, from.y, 1), session);
    let [x, y] = [from.x, from.y];
    try {
      for (let move = 1; move <= MOVES && !data; move++) {
        [x, y] = [from.x + ((to.x - from.x) * move) / MOVES, from.y + ((to.y - from.y) * move) / MOVES];
        await send("Input.dispatchMouseEvent", mouse("mouseMoved", x, y, 1), session);
        await pause(20);
      }
      if (!data) await pause(100);
    } finally {
      // The button never stays down, whatever went wrong on the way.
      if (!data) await send("Input.dispatchMouseEvent", mouse("mouseReleased", x, y, 0), session);
    }
    if (data) for (const type of ["dragEnter", "dragOver", "drop"]) await send("Input.dispatchDragEvent", { type, x: to.x, y: to.y, data }, session);
  } finally {
    guest.debugger.off("message", heard);
    await send("Input.setInterceptDrags", { enabled: false }, session).catch(() => {});
  }
}

/** The keys an agent's press names (crates/cli/src/browser/hub/asks.rs), as Electron's key codes. */
const KEY_CODES: Record<string, string> = {
  Enter: "Return", Escape: "Escape", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Space: "Space",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
};

/** A key as widget events: down, its character where it types one, up. Only a named key or one character. */
export function keyEvents(key: string, modifiers: string[]): Electron.KeyboardInputEvent[] {
  const named = KEY_CODES[key] ?? (/^F([1-9]|1[0-2])$/.test(key) || [...key].length === 1 ? key : null);
  if (!named || !Array.isArray(modifiers) || !modifiers.every((each) => MODIFIERS.includes(each))) throw new Error("Unknown key");
  const mods = modifiers as Electron.KeyboardInputEvent["modifiers"];
  const typing = !modifiers.includes("meta") && !modifiers.includes("control") && ([...key].length === 1 || key === "Enter" || key === "Space");
  const char = key === "Space" ? " " : named;
  return [
    { type: "keyDown", keyCode: named, modifiers: mods },
    ...(typing ? [{ type: "char" as const, keyCode: char, modifiers: mods }] : []),
    { type: "keyUp", keyCode: named, modifiers: mods },
  ];
}
