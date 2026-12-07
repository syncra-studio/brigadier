// A mockup's tab on the phone, its data side (desktop mockup/live.tsx's MockupTab): the record Rust pushes with the
// thread, the notes as Rust keeps them (saved 400 ms after a change, as the Mac's autosave), the hold that keeps its
// dev server up while the sheet is open, and what asks its worker for work or stops it, signed by this iPhone's key
// with no prompt [phone-polish D40, D73, D142].
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type Mockup, type Notes, pickSettled, type Picking } from "../../../app/shared/mockup";
import { failure } from "../../../app/shared/session/run";
import { signed } from "../act/act";
import { forMac, newId } from "../compose/state";
import { thread } from "../mac/mac";

export const NO_NOTES: Notes = { pins: [], all: "" };
/** "1 note", "3 notes" go with a send: each pin, and the one for all variants. */
export const noteCount = (notes: Notes) => notes.pins.length + (notes.all.trim() ? 1 : 0);
const DRAFT_MS = 400;
/** The hold's say-so, inside Rust's 150 s (`subtab::phone_holds`). */
const HOLD_MS = 60_000;

export type Send = "idle" | "sending" | "failed";
/** Each worker's notes the computer hasn't saved yet, kept past the sheet: one lost offline saves on its next opening. */
const unsavedOf = new Map<string, { current: Notes | null }>();

/** Worker `worker`'s mockup as Rust pushed it with the open thread; null till it's in. */
export const useMockupOf = (worker: string): Mockup | null =>
  useSyncExternalStore(thread.subscribe, () => thread.get()?.session?.mockups?.find((m) => m.worker === worker) ?? null);
/** A refused or lost write, in words: one the stream lost waits for the computer [phone-polish D99]. */
export const why = (reply: Record<string, any>) => (reply.error === "closed" ? "Waiting for your computer" : failure(reply));

export function useMockupTab(worker: string) {
  const { run } = forMac();
  const mockup = useMockupOf(worker);
  if (!unsavedOf.has(worker)) unsavedOf.set(worker, { current: null });
  const unsaved = unsavedOf.get(worker)!;
  const [changed, setChanged] = useState<Notes | null>(() => unsaved.current);
  const notes = changed ?? (mockup?.draft as Notes | null | undefined) ?? NO_NOTES;
  const [send, setSend] = useState<Send>("idle");
  const [picking, setPicking] = useState<Picking | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A send's id, the same on its retries till one goes through.
  const cid = useRef<string | null>(null);
  const save = () => {
    const draft = unsaved.current;
    // Kept till saved, as the Mac's: one that fails saves again with the next change, the next hold or the next opening.
    if (draft)
      void run(["mockup", worker, "draft", JSON.stringify(draft)]).then((reply) => {
        if (reply.ok === true && unsaved.current === draft) unsaved.current = null;
      });
  };
  useEffect(() => {
    if (!changed) return;
    unsaved.current = changed;
    const timer = setTimeout(save, DRAFT_MS);
    return () => clearTimeout(timer);
  }, [worker, changed]);
  useEffect(() => {
    const hold = () => (void run(["mockup", worker, "hold"]), save());
    hold();
    const timer = setInterval(hold, HOLD_MS);
    return () => (clearInterval(timer), save());
  }, [worker]);
  useEffect(() => {
    if (pickSettled(mockup, picking)) setPicking(null);
  }, [mockup?.pick, mockup?.rounds.length, picking]);

  /** A write that starts or stops work, signed; its failure in words, else null. */
  const act = async (args: string[]) => {
    setError(null);
    const reply = await signed(["mockup", worker, ...args]);
    if (reply.ok === true) return null;
    const words = why(reply);
    setError(words);
    return words;
  };
  return {
    mockup: mockup && picking && !mockup.pick ? { ...mockup, status: { kind: "building" as const, pick: picking.letter } } : mockup,
    notes,
    sending: send,
    picking,
    error,
    onNotes: setChanged,
    /** The notes, or with `draw` a missing variant asked for alone, or with `from` new directions from one. */
    send: async (round: number, to?: { from?: string; draw?: string }) => {
      setSend("sending");
      const sent = to?.draw ? NO_NOTES : notes;
      if (!to?.draw) unsaved.current = null;
      cid.current ??= newId();
      const reply = await signed(["mockup", worker, "send", JSON.stringify({ ...sent, round, cid: cid.current, ...to })]);
      if (reply.ok !== true) {
        if (!to?.draw) unsaved.current ??= sent;
        // A refused send never went: its retry is a new one.
        if (reply.error === "refused") cid.current = null;
        setError(why(reply));
        return setSend("failed");
      }
      cid.current = null;
      if (!to?.draw) setChanged(NO_NOTES);
      setError(null);
      setSend("idle");
    },
    /** The pick goes to the worker to wire in, the unsent notes with it. */
    use: async (letter: string, round: number) => {
      setPicking({ letter, round });
      unsaved.current = null;
      if (await act(["use", letter, JSON.stringify({ ...notes, round })])) {
        setPicking(null);
        unsaved.current ??= notes;
        return;
      }
      setChanged(NO_NOTES);
    },
    again: (letter: string, round: number) => void act(["again", String(round), letter]),
    dismiss: async (letter: string, round: number) => !(await act(["dismiss", String(round), letter])),
    end: () => act(["end"]),
    /** Brigadier checks a variant's page again, as the Mac's Retry. */
    recheck: (letter: string, round: number) => void act(["recheck", String(round), letter]),
  };
}

export type MockupTab = ReturnType<typeof useMockupTab>;
