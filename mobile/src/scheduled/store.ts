// Each computer's schedules (app/shared/schedules.ts), read once it's signed in and again as its chats move. A change is
// signed; one that never left waits for the computer, one that may have been done is read again, never sent twice.
import { useEffect, useSyncExternalStore } from "react";
import type { Frame } from "../../../app/shared/client";
import { blankOf, projectOf } from "../../../app/shared/scheduled";
import { runsMoved, type Schedule, scheduledStore } from "../../../app/shared/schedules";
import { store } from "../../../app/shared/store";
import { signed, unanswered } from "../act/act";
import { forMac, newId } from "../compose/state";
import { computers } from "../mac/mac";
import { refusal } from "../powers/powers";
import { scratch } from "../start/tint";

/** A computer from before the phone's Scheduled refuses the list itself. */
export const OLD = "Update Brigadier on your computer to use Scheduled from this iPhone.";

function settled(args: string[], reply: Frame): Frame {
  if (args[1] === "list") return reply.error === "Not from the phone" ? { ok: false, error: "old", message: OLD } : reply.offline ? { ...reply, error: "disconnected" } : reply;
  // A run asked for now never starts by itself hours later.
  if (reply.offline) return args[1] === "run" ? reply : { ...reply, error: "disconnected" };
  return unanswered(reply) ? { ...reply, error: "unsure" } : reply;
}

const stores = new Map<string, ReturnType<typeof scheduledStore>>();
export function schedulesOf(pc: string) {
  const kept = stores.get(pc) ?? scheduledStore((args, done) => void (args[1] === "list" ? forMac(pc).run(args) : signed(args, undefined, pc)).then((reply) => done(settled(args, reply))), refusal);
  stores.set(pc, kept);
  return kept;
}

/** Computer `pc`'s schedules, its chats and whether it's connected, kept read while a page shows them. */
export function useScheduled(pc: string) {
  const kept = schedulesOf(pc);
  const state = useSyncExternalStore(kept.subscribe, kept.get);
  const lists = useSyncExternalStore(computers.subscribe, () => computers.get()[pc]);
  const ready = Boolean(lists?.ready);
  const moved = runsMoved(lists?.rows);
  useEffect(() => {
    if (ready) (kept.read(), kept.pump());
  }, [kept, ready]);
  useEffect(() => {
    if (ready) kept.reread();
  }, [moved]);
  // Saved, the next one starts blank; refused, its words are still here.
  useEffect(() => {
    const draft = drafts.get()[pc];
    if (draft && !state.saving && state.schedules?.some((each) => each.id === draft.id)) setDraft(pc, blank(projectOf(draft)));
  }, [pc, state]);
  return { ...state, kept, ready, rows: lists?.rows ?? [], projects: lists?.projects ?? [] };
}

/** The new schedule being written on each computer, kept while the app runs. */
export const drafts = store<Record<string, Schedule>>({});
export const blank = (project = ""): Schedule => blankOf(newId(), project ? ["--project", project] : scratch());
export const setDraft = (pc: string, draft: Schedule) => drafts.set({ ...drafts.get(), [pc]: draft });
