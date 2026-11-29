// Mockup only: fake storage counts, and the frame a Settings page draws in.
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { TooltipProvider } from "../../src/components/tooltip";
import { type Chat, type Holder, storageOf } from "../../src/settings/storage-data";

const G = 1e9;
const M = 1e6;
let n = 0;
const holder = (title: string, more: Partial<Holder> = {}): Holder => ({ id: `h${n++}`, title, archived: false, worker: false, working: false, unmerged: false, goes: {}, archives: more.archived ? [] : ["build", "temp", "worktrees"], ...more });
const chat = (title: string, project: string | null, more: Partial<Holder> = {}, workers: Holder[] = []): Chat => ({ ...holder(title, more), project, workers });
const worker = (title: string, more: Partial<Holder> = {}) => holder(title, { worker: true, ...more });

export const chats: Chat[] = [
  chat("Settings redesign", "brigadier", { working: true }, [worker("Storage page", { working: true }), worker("Routing jobs", { goes: { build: "build" } }), worker("Model picker footer", { goes: { build: "build" } })]),
  chat("Phone build 6 for the App Store", "brigadier", {}, [worker("Privacy links", { unmerged: true }), worker("Samples in Debug", { goes: { build: "build" } })]),
  chat("Landing page copy", "website", { archived: true, goes: { build: "left", temp: "left", worktrees: "left" } }),
  chat("Uninstall on Windows", "brigadier", { archived: true, goes: { build: "left", worktrees: "left", temp: "left" } }),
  chat("Sync crash on iOS 19", "mobile", {}, [worker("Repro", { goes: { build: "build" } })]),
  chat("Docs search", "website"),
  chat("Weekly notes", null),
  chat("Relay timeouts", "brigadier", { archived: true, unmerged: true, goes: { build: "left", temp: "left" } }),
  chat("Pricing table", "website"),
  chat("Push notifications", "mobile", { archived: true, goes: { build: "left", worktrees: "left" } }),
  chat("Trip plan", null),
  chat("Onboarding sound", "brigadier"),
  chat("Icon set", "mobile"),
];
const ids = chats.flatMap((each) => [each, ...each.workers]).map((each) => each.id);
// Sizes by holder, in the order above: the chat, then its workers.
const of = (values: number[]) => Object.fromEntries(ids.map((id, at) => [id, values[at] ?? 0]));
export const counted = {
  chats,
  free: 128 * G,
  freeing: null,
  sizes: {
    build: of([0.4 * G, 1.1 * G, 1.6 * G, 1.3 * G, 0.2 * G, 0.6 * G, 1.4 * G, 0.9 * G, 0, 0.8 * G, 0.1 * G, 0, 0.5 * G, 0, 0.6 * G, 0, 0.3 * G, 0]),
    worktrees: of([180 * M, 220 * M, 210 * M, 200 * M, 120 * M, 140 * M, 300 * M, 260 * M, 90 * M, 110 * M, 60 * M, 10 * M, 0, 80 * M, 40 * M, 120 * M, 0, 30 * M, 20 * M]),
    temp: of([60 * M, 20 * M, 10 * M, 15 * M, 5 * M, 30 * M, 90 * M, 70 * M, 10 * M, 0, 20 * M, 5 * M, 40 * M, 0, 10 * M, 0, 5 * M, 0]),
    history: of([340 * M, 40 * M, 30 * M, 35 * M, 120 * M, 30 * M, 60 * M, 80 * M, 50 * M, 20 * M, 90 * M, 140 * M, 70 * M, 40 * M, 60 * M, 110 * M, 30 * M, 20 * M]),
  },
  whole: { browser: 0.62 * G, programs: 1.9 * G },
};

export const storage = storageOf(counted, { free: () => {}, recount: () => {} }, 5);

/** Draws a variant as Settings › Storage, at the main area's width. */
export function show(page: ReactNode) {
  createRoot(document.getElementById("root")!).render(
    <TooltipProvider>
      <div className="flex h-screen">{page}</div>
    </TooltipProvider>,
  );
}
