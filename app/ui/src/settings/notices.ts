import { useEffect } from "react";

import { type Row, view } from "../daemon";
import { useLiveLid, useLiveRowsWord } from "../daemon-hooks";
import { errorText, run } from "../onboarding/api";
import { getSettings, setSetting, useSettings } from "./api";
import { statusWords } from "../sidebar/words";

/*
 * macOS notices and the Dock badge, mounted for the app's lifetime [D200, D2004, D2012]. Rust says what is worth a
 * notice: each row's `notice`, one id per occasion. The page only delivers it, by the user's settings, and skips
 * the session on screen while the window has focus. Ids already there when the app opens, or seen before a
 * reconnect, are never sent again. The low battery's, with the lid closed too, isn't a session's: it comes beside the
 * rows, goes as one that needs you, and is sent once per discharge even when the app opens after it.
 */

type Notice = { id: string; kind: "question" | "approval" | "pick" | "sign_in" | "done" | "failed"; text: string | null; held?: boolean };

const seen = new Set<string>();
let started = false;

const titleOf = (row: Row) => row.title || "Untitled";

/**
 * The menu bar's and the Live work strip's Stop of a session's computer use, as the composer's: the turn ends, and
 * the computer with it [D907]. A Stop that fails says so in a notice, as the window may be hidden.
 */
export const stopComputer = (id: string) =>
  // Paused first: its next step waits at once, not till the daemon sees the turn end, and then answers Stopped.
  run(["computer", "pause", id])
    .catch(() => undefined)
    .then(() => run(["stop", id]))
    .then((reply) => {
      if (reply.ok !== true) throw new Error(typeof reply.error === "string" ? reply.error : "Brigadier couldn't stop it.");
    })
    .catch((cause: unknown) => sendNotice({ title: "Couldn't stop computer use", body: errorText(cause), session: id }).catch((error: unknown) => console.error(error)));

// The words are the UI's; Rust sends what happened [D64].
function words(row: Row, notice: Notice): { title: string; body: string } {
  switch (notice.kind) {
    case "question":
      return { title: "A question for you", body: notice.text || titleOf(row) };
    case "approval":
      return { title: "Awaiting approval", body: titleOf(row) };
    // A mockup round ready to pick, PROPOSED words [C78].
    case "pick":
      return { title: "A mockup to pick from", body: titleOf(row) };
    case "sign_in":
      return { title: "Sign-in needed", body: notice.text || titleOf(row) };
    case "done":
      return { title: titleOf(row), body: notice.text || "Done" };
    case "failed":
      // A limit isn't an error to act on: it says so, and when it resets or carries on, as the row does [C34, C54].
      if (row.state === "limited") return { title: titleOf(row), body: statusWords({ ...row, mark: null, switching: false }) ?? "Usage limit" };
      return { title: titleOf(row), body: notice.text ? `Stopped with an error: ${notice.text}` : "Stopped with an error" };
  }
}

/** Sends one notice and keeps what macOS did with it, which is all Electron can tell of its permission [D2024]. */
export async function sendNotice(notice: { title: string; body: string; session?: string }): Promise<void> {
  const settings = getSettings();
  const result = await window.brigadier?.notify({ ...notice, silent: settings ? !settings.sound : false, sound: settings?.notice_sound });
  const now = result === "blocked" ? "blocked" : result === "shown" ? "sent" : null;
  if (now && settings?.notices !== now) await setSetting("notices", now);
}

function deliver(row: Row, notice: Notice, open: string): void {
  const settings = getSettings();
  if (!settings || row.archived) return;
  const focused = document.hasFocus();
  if (focused && open.split(" ").includes(row.id)) return;
  const needs = notice.kind !== "done" && notice.kind !== "failed";
  const wanted = needs ? settings.notify_needs_you : settings.notify_finished === "always" || (settings.notify_finished === "background" && !focused);
  if (wanted) void sendNotice({ ...words(row, notice), session: row.id }).catch((error: unknown) => console.error(error));
}

const noticeOf = (row: Row) => (row as Row & { notice?: Notice | null }).notice;
// Each row's notice, workers' too, and whether it's held: what a new one or a let go one changes.
const noticesWord = (all: readonly Row[] | undefined) => (all ? all.flatMap((row) => (noticeOf(row) && !row.noteChat ? [`${row.id} ${noticeOf(row)!.id} ${Boolean(noticeOf(row)!.held)}`] : [])).join("\n") : "-");
// What a Quit would end, so it asks first (app/main/tray.ts): workers and what's left running in the background too.
const workingWord = (all: readonly Row[] | undefined) => {
  const live = all?.filter((row) => !row.archived) ?? [];
  return JSON.stringify({
    chats: live.filter((row) => row.works && !row.worker).length,
    workers: live.filter((row) => row.works && row.worker).length,
    background: live.reduce((sum, row) => sum + (row.background?.length ?? 0) + (row.watches?.length ?? 0), 0),
  });
};
// Who uses the computer now and who waits in line for it, each named by the chat it's in (a worker's lead chat), for
// the menu bar item and the update's wait [D907, D957].
// Not between a turn's calls, where its Live work row stays: only a call at the computer or in line for it.
const usingWord = (all: readonly Row[] | undefined) => {
  const users = (all ?? []).filter((row) => row.computerUse && (row.computer || row.computerUse.state === "queued")).sort((a, b) => Number(b.computerUse?.state === "running") - Number(a.computerUse?.state === "running"));
  return JSON.stringify(
    users.map((row) => {
      const chat = all?.find((other) => other.id === row.worker?.root) ?? row;
      return { id: row.id, chat: chat.id, title: titleOf(chat), queued: row.computerUse?.state === "queued" };
    }),
  );
};

// Workers aren't in the sidebar, so one that failed could never be cleared: their asks and ends reach the lead.
const badgeWord = (all: readonly Row[] | undefined) =>
  String((all ?? []).filter((row) => !row.worker && !row.noteChat && !row.archived && (row.mark === "needs" || row.mark === "amber")).length);
// The menu bar item's Running list, as the old app's: sessions an agent works in now, not workers or archived ones.
const runningWord = (all: readonly Row[] | undefined) =>
  JSON.stringify((all ?? []).filter((row) => !row.worker && !row.noteChat && row.works && !row.archived).map((row) => ({ id: row.id, title: titleOf(row) })));

/**
 * Delivers Rust's notices, keeps the Dock's badge at the count of sessions that need you and the menu bar's Running
 * list. Each follows only the words it sends, so a worker's tick that changes none of them does nothing. `open`: the
 * sessions on screen, a space between.
 */
export function useNotices(open: string): void {
  const warned = useLiveLid()?.warned;
  const settings = useSettings().value;
  const told = useLiveRowsWord(noticesWord);
  useEffect(() => {
    // Waits for the settings once started: a notice marked seen before they load was never sent.
    if (!view.rows || (started && !settings)) return;
    for (const row of view.rows) {
      const notice = noticeOf(row);
      if (!notice || row.noteChat) continue;
      const key = `${row.id} ${notice.id}`;
      if (seen.has(key)) continue;
      // Held while Rust's automatic switch may still carry the work on: it goes once it isn't, even if held at launch.
      if (notice.held) continue;
      seen.add(key);
      // What was already there when the app opened was told before, or happened while it was shut.
      if (started) deliver(row, notice, open);
    }
    started = true;
  }, [told, open, settings]);
  // The one told is kept across launches: Rust says it only while it's true, so one the app was shut for still goes.
  useEffect(() => {
    if (!warned || !settings || localStorage.getItem("lidWarned") === String(warned.at)) return;
    localStorage.setItem("lidWarned", String(warned.at));
    if (!settings.notify_needs_you) return;
    sendNotice({ title: "Plug in, or Brigadier sleeps at 10%", body: `The battery is at ${warned.percent}%. At 10%, the computer sleeps with the lid closed.` }).catch((error: unknown) => console.error(error));
  }, [warned, settings]);
  const count = Number(useLiveRowsWord(badgeWord));
  useEffect(() => window.brigadier?.badge(count), [count]);
  const running = useLiveRowsWord(runningWord);
  useEffect(() => window.brigadier?.running(JSON.parse(running)), [running]);
  const working = useLiveRowsWord(workingWord);
  useEffect(() => window.brigadier?.working(JSON.parse(working)), [working]);
  const using = useLiveRowsWord(usingWord);
  useEffect(() => window.brigadier?.usingComputer(JSON.parse(using)), [using]);
  useEffect(() => window.brigadier?.onComputerStop((id) => void stopComputer(id)), []);
  // A click on a notice opens its session.
  useEffect(() => window.brigadier?.onNoticeClick((id) => (window.location.hash = `#thread/${encodeURIComponent(id)}`)), []);
}
