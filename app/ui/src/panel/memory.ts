import { useEffect, useSyncExternalStore } from "react";

import { showToast } from "../components/toast";
import { ask, useDaemonStatus } from "../daemon";
import { own } from "../shell/tab-store";

/*
 * What the side remembers [D1014, D1033], per chat (owner, 2026-12-07): open or closed, the files and whether the
 * device has it to itself (D1287); a chat never toggled starts closed. Its width is one for the whole app, as is the
 * terminal panel's height. Rust keeps it
 * (crates/cli/src/panel.rs), every chat's read on connect so a chat shows its own from the first frame; this shows each
 * change at once and takes Rust's answer when it's newer, as the tabs do [D30, D71]. A change the link took is sent
 * again on reconnect: each is safe twice.
 */

export type PanelView = "device" | "files";
type Chat = { open: boolean; files: boolean; device: boolean };
// `known`: Rust's word read since launch.
type Memory = Chat & { width: number | null; height: number | null; known: boolean };
// `owner` "" for the width, the whole app's.
type Change = { owner: string; args: string[]; change: (now: Memory) => Memory; out?: boolean };

const UNTOUCHED: Chat = { open: false, files: false, device: false };
const rust = new Map<string, { rev: number; chat: Chat }>();
let width = { rev: -1, px: null as number | null, height: null as number | null };
let pending: Change[] = [];
let shown = new Map<string, Memory>();
let known = false;
const listeners = new Set<() => void>();

function memoryOf(key: string): Memory {
  let now = shown.get(key);
  if (!now) {
    const base = { ...(rust.get(key)?.chat ?? UNTOUCHED), width: width.px, height: width.height, known };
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
    // An older Rust's one view; the summary it kept here is the chat's own card now (summary-pane.tsx).
    const files = Array.isArray(reply.cards) ? reply.cards.includes("files") : reply.view === "files";
    rust.set(owner, { rev: reply.rev, chat: { open: Boolean(reply.open), files, device: Boolean(reply.device) || reply.view === "device" } });
  }
  if (typeof reply.wrev === "number" && reply.wrev > width.rev) width = { rev: reply.wrev, px: reply.width ?? null, height: reply.height ?? null };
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
  const { daemon } = useDaemonStatus();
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
  const onOff = (on: boolean) => (on ? "on" : "off");
  const args = [key, ...(next.open === undefined ? [] : ["open", onOff(next.open)]), ...(next.files === undefined ? [] : ["cards", next.files ? "files" : "none"]), ...(next.device === undefined ? [] : ["device", onOff(next.device)])];
  act(key, args, (now) => ({ ...now, ...next }));
}

export function setPanelOpen(owner: string, open: boolean) {
  setPanelSide(owner, { open });
}

export function setPanelWidth(width: number) {
  act("", ["width", String(width)], (now) => ({ ...now, width }));
}

/** The terminal panel's height, the whole app's. */
export function setPanelHeight(height: number) {
  act("", ["height", String(height)], (now) => ({ ...now, height }));
}

/** The device takes the side, or gives it back to the files if they were on; else it closes. */
export function setPanelDevice(owner: string, on: boolean) {
  setPanelSide(owner, { device: on, open: on || memoryOf(own(owner)).files });
}

/** A session made from Home opens as its draft was (`start --carry-tabs`), from its first frame. */
export function carryPanel(from: string, to: string) {
  const chat = memoryOf(from);
  if (chat.open && !rust.has(to)) rust.set(to, { rev: 0, chat: { open: true, files: chat.files, device: chat.device } });
  draw();
}

/** A start Rust gave back made no session: what it held for that one goes, never sent. */
export function dropPanel(owner: string) {
  pending = pending.filter((each) => each.owner !== owner);
  rust.delete(owner);
  draw();
}
