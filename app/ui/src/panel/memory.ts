import { useEffect, useSyncExternalStore } from "react";

import { showToast } from "../components/toast";
import { ask, useDaemon } from "../daemon";
import { own } from "../shell/tab-store";

/*
 * What the side remembers [D1014, D1033], per chat (owner, 2026-12-07): open or closed, its cards (the summary, plan
 * and files, shown together) and whether the device has it to itself (D1287); a chat never toggled starts as the summary was last left, open until hidden [D134]. Its width is
 * one for the whole app. Rust keeps it
 * (crates/cli/src/panel.rs), every chat's read on connect so a chat shows its own from the first frame; this shows each
 * change at once and takes Rust's answer when it's newer, as the tabs do [D30, D71]. A change the link took is sent
 * again on reconnect: each is safe twice.
 */

export type SideCard = "summary" | "plan" | "files";
export type PanelView = SideCard | "device";
/** The cards in the order they stack. */
export const CARDS: readonly SideCard[] = ["summary", "plan", "files"];
type Chat = { open: boolean; cards: SideCard[]; device: boolean };
// `known`: Rust's word read since launch.
type Memory = Chat & { width: number | null; known: boolean };
// `owner` "" for the width, the whole app's.
type Change = { owner: string; args: string[]; change: (now: Memory) => Memory; out?: boolean };

const untouched = (): Chat => ({ open: localStorage.getItem("summary-pinned") !== "false", cards: ["summary"], device: false });
const ordered = (cards: readonly string[]): SideCard[] => CARDS.filter((card) => cards.includes(card));
const rust = new Map<string, { rev: number; chat: Chat }>();
let width = { rev: -1, px: null as number | null };
let pending: Change[] = [];
let shown = new Map<string, Memory>();
let known = false;
const listeners = new Set<() => void>();

function memoryOf(key: string): Memory {
  let now = shown.get(key);
  if (!now) {
    const base = { ...(rust.get(key)?.chat ?? untouched()), width: width.px, known };
    now = pending.reduce((was, each) => (each.owner === key || each.owner === "" ? each.change(was) : was), base);
    shown.set(key, now);
  }
  return now;
}

function draw() {
  shown = new Map();
  for (const listener of listeners) listener();
}

/** Rust's word on one chat, or the width, only when newer than the last. */
function take(owner: string, reply: Record<string, any>) {
  if (typeof reply.rev === "number" && reply.rev > (rust.get(owner)?.rev ?? -1)) {
    // An older Rust's one view: the files, the device or else the summary.
    const cards = Array.isArray(reply.cards) ? ordered(reply.cards) : reply.view === "files" ? ["files" as const] : reply.view === "device" ? [] : ["summary" as const];
    rust.set(owner, { rev: reply.rev, chat: { open: Boolean(reply.open), cards, device: Boolean(reply.device) || reply.view === "device" } });
  }
  if (typeof reply.wrev === "number" && reply.wrev > width.rev) width = { rev: reply.wrev, px: reply.width ?? null };
}

/** One chat's changes go in order, each chat's apart, as the tabs': a session still being made holds only its own
 * (daemon.ts holds a run naming it till Rust has it). */
function pump(owner: string) {
  const change = pending.find((each) => each.owner === owner);
  if (!change || change.out) return;
  change.out = true;
  ask({ op: "run", args: ["panel", ...change.args] }, (reply) => {
    if (!pending.includes(change)) return;
    if (reply.error === "disconnected") return void (change.out = false);
    pending = pending.filter((each) => each !== change);
    if (reply.ok) take(change.owner, reply);
    else showToast(String(reply.error), { tone: "error" });
    draw();
    pump(owner);
  });
}

function act(owner: string, args: string[], change: (now: Memory) => Memory) {
  pending.push({ owner, args, change });
  draw();
  pump(owner);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `owner`'s panel: a session's, or Home's draft's. */
export function usePanelMemory(owner: string): Memory {
  return useSyncExternalStore(subscribe, () => memoryOf(own(owner)));
}

/** `owner`'s panel now, outside React. */
export const panelNow = (owner: string): Memory => memoryOf(own(owner));

/** Reads every chat's on every connect, and sends again what the link took. */
export function usePanelFromRust(): void {
  const { daemon } = useDaemon();
  useEffect(() => {
    if (!daemon) return;
    ask({ op: "run", args: ["panel"] }, (reply) => {
      if (!reply.ok) return;
      known = true;
      take("", reply);
      for (const [owner, chat] of Object.entries(reply.owners ?? {})) take(owner, chat as Record<string, any>);
      draw();
    });
    for (const owner of new Set(pending.map((each) => each.owner))) pump(owner);
  }, [daemon]);
}

/** Sets what's given of `owner`'s side, the rest kept. */
export function setPanelSide(owner: string, next: Partial<Chat>) {
  const key = own(owner);
  const cards = next.cards && ordered(next.cards);
  const onOff = (on: boolean) => (on ? "on" : "off");
  const args = [key, ...(next.open === undefined ? [] : ["open", onOff(next.open)]), ...(cards ? ["cards", cards.join(",") || "none"] : []), ...(next.device === undefined ? [] : ["device", onOff(next.device)])];
  act(key, args, (now) => ({ ...now, ...next, cards: cards ?? now.cards }));
}

export function setPanelOpen(owner: string, open: boolean) {
  setPanelSide(owner, { open });
}

export function setPanelWidth(width: number) {
  act("", ["width", String(width)], (now) => ({ ...now, width }));
}

/** Opens `owner`'s side on this view: the device to itself, a card beside those shown. */
export function setPanelView(owner: string, view: PanelView) {
  if (view === "device") setPanelSide(owner, { device: true, open: true });
  else setPanelSide(owner, { cards: [...memoryOf(own(owner)).cards, view], device: false, open: true });
}

/** The device takes the side, or gives it back to the cards it had; none, it closes. */
export function setPanelDevice(owner: string, on: boolean) {
  setPanelSide(owner, { device: on, open: on || memoryOf(own(owner)).cards.length > 0 });
}

/** A session made from Home opens as its draft was (`start --carry-tabs`), from its first frame. */
export function carryPanel(from: string, to: string) {
  const chat = memoryOf(from);
  if (chat.open && !rust.has(to)) rust.set(to, { rev: 0, chat: { open: true, cards: chat.cards, device: chat.device } });
  draw();
}

/** A start Rust gave back made no session: what it held for that one goes, never sent. */
export function dropPanel(owner: string) {
  pending = pending.filter((each) => each.owner !== owner);
  rust.delete(owner);
  draw();
}
