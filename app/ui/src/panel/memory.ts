import { useEffect, useSyncExternalStore } from "react";

import { showToast } from "../components/toast";
import { ask, useDaemon } from "../daemon";
import { own } from "../shell/tab-store";

/*
 * What the side remembers [D1014, D1033], per chat (owner, 2026-12-07): open or closed and its view (the summary,
 * files or the device, D1287); a chat never toggled starts as the summary was last left, open until hidden [D134]. Its width is
 * one for the whole app. Rust keeps it
 * (crates/cli/src/panel.rs), every chat's read on connect so a chat shows its own from the first frame; this shows each
 * change at once and takes Rust's answer when it's newer, as the tabs do [D30, D71]. A change the link took is sent
 * again on reconnect: each is safe twice.
 */

export type PanelView = "summary" | "files" | "device";
type Chat = { open: boolean; view: PanelView };
// `known`: Rust's word read since launch.
type Memory = Chat & { width: number | null; known: boolean };
// `owner` "" for the width, the whole app's.
type Change = { owner: string; args: string[]; change: (now: Memory) => Memory; out?: boolean };

const untouched = (): Chat => ({ open: localStorage.getItem("summary-pinned") !== "false", view: "summary" });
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
  if (typeof reply.rev === "number" && reply.rev > (rust.get(owner)?.rev ?? -1)) rust.set(owner, { rev: reply.rev, chat: { open: Boolean(reply.open), view: reply.view === "device" || reply.view === "files" ? reply.view : "summary" } });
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

export function setPanelOpen(owner: string, open: boolean) {
  const key = own(owner);
  act(key, [key, "open", open ? "on" : "off"], (now) => ({ ...now, open }));
}

export function setPanelWidth(width: number) {
  act("", ["width", String(width)], (now) => ({ ...now, width }));
}

/** Shows `owner`'s panel on this view. */
export function setPanelView(owner: string, view: PanelView) {
  const key = own(owner);
  act(key, [key, "view", view], (now) => ({ ...now, view, open: true }));
}

/** A session made from Home opens as its draft was (`start --carry-tabs`), from its first frame. */
export function carryPanel(from: string, to: string) {
  const chat = memoryOf(from);
  if (chat.open && !rust.has(to)) rust.set(to, { rev: 0, chat: { open: true, view: chat.view } });
  draw();
}

/** A start Rust gave back made no session: what it held for that one goes, never sent. */
export function dropPanel(owner: string) {
  pending = pending.filter((each) => each.owner !== owner);
  rust.delete(owner);
  draw();
}
