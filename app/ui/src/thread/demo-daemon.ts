// Stands in for the daemon on the demo's Cards page: the real client talks to it over the port the app's window would hand over.
import { useEffect, useLayoutEffect } from "react";

import { client, type Frame } from "../../../shared/client";
import type { Project, Row } from "../../../shared/rows";
import type { Session } from "./item";

/** How long an answer takes, about as the real one. */
export const DELAY_MS = 500;
export const later = (run: () => void, ms = DELAY_MS) => void setTimeout(run, ms);

/** What a command answers: a frame's fields, `ok` unless it says else. `takes`: how long it takes, in ms. */
type Answer = (args: string[], frame: Frame) => Frame;
const answers = new Map<string, Answer>();
/** `words`: the command's first words, joined with spaces; the longest that fits answers. Returns what puts back the answer from before. */
export function onRun(words: string, answer: Answer): () => void {
  const before = answers.get(words);
  answers.set(words, answer);
  return () => {
    if (answers.get(words) !== answer) return;
    if (before) answers.set(words, before);
    else answers.delete(words);
  };
}
const answered = new Set<(command: string) => void>();
/** Hears each command once it's answered, its words joined with spaces. */
export const onAnswered = (listener: (command: string) => void) => (answered.add(listener), () => void answered.delete(listener));
/** An answer while its entry shows; there before the entry's own effects, which may ask. */
export function useRun(words: string, answer: Answer): void {
  useLayoutEffect(() => onRun(words, answer));
}

const rows = new Map<string, Row>();
const threads = new Map<string, Session>();
const lists: Frame = { projects: [], spaces: [], folders: [], usage: {}, picks: {} };
let port: MessagePort | undefined;
let n = 0;
let watch: { re: number; id: string; n: number } | undefined;
const wire = client((frame) => port?.postMessage(frame), heard);

function heard(frame: Frame): void {
  const send = (fields: Frame) => void wire.send({ id: undefined, re: frame.id, ok: true, ...fields });
  const reply = (fields: Frame, ms = 0) => later(() => send(fields), ms);
  // At once: a row put meanwhile would reach the page before the older list, and be lost.
  if (frame.op === "subscribe") return send({ n, rows: [...rows.values()], gone: [], ...lists });
  if (frame.op === "thread") {
    watch = { re: frame.id, id: frame.session, n: 0 };
    const session = threads.get(frame.session);
    return session ? reply({ n: 0, session }, DELAY_MS) : reply({ ok: false, error: rows.has(frame.session) ? "timed out" : "not_found" }, DELAY_MS);
  }
  if (frame.op === "peek") return reply(threads.has(frame.session) ? { session: threads.get(frame.session) } : { ok: false, error: "not_found" });
  const args = [...(frame.op === "run" ? [] : [frame.op]), ...((frame.args ?? []) as unknown[]).map(String)];
  for (let count = args.length; count > 0; count--) {
    const answer = answers.get(args.slice(0, count).join(" "));
    if (!answer) continue;
    const { takes = DELAY_MS, ...fields } = answer(args, frame);
    reply(fields, takes);
    return later(() => answered.forEach((listen) => listen(args.join(" "))), takes);
  }
  console.info("stand-in: plain yes to", args.join(" ").slice(0, 200));
  reply({}, DELAY_MS);
}

/** The list as it stands, sent on: `gone` are the rows that left it. */
function push(changed: Row[], gone: string[] = []): void {
  if (port) wire.send({ id: undefined, n: ++n, rows: changed, gone, ...lists });
}

/** A chat's row, for what reads one; the rest of its facts as an idle chat's. */
export function putRow(id: string, facts: Partial<Row> = {}): void {
  const row: Row = {
    id, title: "Tide tables", state: "idle", reason: null, mark: null, resets: null, sent: Date.now(), finished: Date.now(),
    project: "p-demo", backend: "agent-a", updated: Date.now(), items: 1, error: null, folder: "/srv/tides", ...facts,
  };
  rows.set(id, row);
  push([row]);
}
/** A chat's row while its entry shows, in step with `facts`; there before the entry's own effects, which may change it. */
export function useRowOf(id: string, facts: Partial<Row> = {}): void {
  const key = JSON.stringify(facts);
  useLayoutEffect(() => putRow(id, JSON.parse(key)), [id, key]);
  useEffect(
    () => () => {
      rows.delete(id);
      push([], [id]);
    },
    [id],
  );
}
/** A chat's messages, for the open thread and a peek; none: it can't be read. */
export function putThread(id: string, session: Session | null): void {
  if (session) threads.set(id, session);
  else threads.delete(id);
  if (watch?.id === id && session) wire.send({ id: undefined, thread: id, watch: watch.re, reset: true, n: ++watch.n });
}
/** The lists beside the rows: projects, spaces, usage. */
export function putLists(next: Frame): void {
  Object.assign(lists, next);
  push([]);
}

export const PROJECTS: Project[] = [
  { id: "p-demo", name: "Tides", folder: "/srv/tides", trusted: true, setup: "", include: [], added: 1 },
  { id: "p-site", name: "Website", folder: "/srv/site", trusted: true, setup: "", include: [], added: 2 },
];
lists.projects = PROJECTS;

/** Links the page to the stand-in, as the window links it to the daemon. */
export function link(): void {
  if (port) return;
  const channel = new MessageChannel();
  port = channel.port2;
  wire.reset();
  port.onmessage = ({ data }: MessageEvent<Uint8Array>) => wire.receive(data);
  window.postMessage("daemon-port", window.location.origin, [channel.port1]);
  wire.send({ id: undefined, status: "running", pid: 1, version: "0.0.0", build: 1 });
}
/** Cuts the link, as a stopped daemon does. */
export function cut(): void {
  port?.postMessage(null);
  port = undefined;
  watch = undefined;
}
