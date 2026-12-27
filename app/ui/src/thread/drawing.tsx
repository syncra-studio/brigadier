import { type ReactNode, useContext, useEffect, useRef, useState } from "react";

import { DRAW_WORDS as D, drawAnswerArgs, drawFailedArgs, type Drawing, drawSkipArgs, type DrawValue, type FromPage } from "../../../shared/draw";
import { useAnswering } from "../../../shared/draw-answer";
import { liveLine } from "../../../shared/session/turn";
import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { ErrorLine } from "../components/error-line";
import { viewImage } from "../components/image-viewer";
import { SettingsCard } from "../components/settings-card";
import { useRowState } from "../daemon";
import { Expand } from "../icons";
import { daemonRun, failure } from "../session/composer";
import { sendMessage, useOnItsWay } from "../session/sent";
import { useSettings } from "../settings/api";
import { AnsweredCard } from "./drawing-answer";
import { DrawingFrame, pressedIn, Room, tell } from "./drawing-frame";
import type { Item } from "./item";
import { KeptHold } from "./kept";

type Row = { item: Extract<Item, { kind: "drawing" }> };

const Making = ({ children }: { children: string }) => <p role="status" className="py-1.5 text-sm leading-5.25"><span className="shimmer">{children}</span></p>;

/** Sends an answer and gives back what went wrong. */
const run = async (args: string[]) => {
  const reply = await daemonRun(args);
  return reply.ok === true ? null : failure(reply);
};

/** Revisions the user asked for again, till a new one takes their place. */
const asked = new Set<string>();

function Failed({ item, session }: { item: Drawing; session?: string }) {
  const revision = JSON.stringify([session, item.drawing, item.rev]);
  const [again, setAgain] = useState(() => asked.has(revision));
  const sending = useOnItsWay(session ?? "");
  const works = liveLine(useRowState(session)) !== null;
  if (again && (sending || works)) return <Making>{D.drawing(item.title, true)}</Making>;
  const redraw = () => {
    asked.add(revision);
    setAgain(true);
    void sendMessage(daemonRun, session!, D.again(item.title));
  };
  return (
    <p role="status" className="flex flex-wrap items-baseline gap-x-2 py-1.5 text-sm text-muted-foreground">
      {D.failed}
      {session && <Button variant="link-blue" size="inline" onClick={redraw}>{D.retry}</Button>}
    </p>
  );
}

/** A drawing in the chat [f12]: being drawn, on the page under its title, as a form in its box, or the record of its answer. */
export function DrawingRow({ item }: Row) {
  const at = useContext(SessionOfThread);
  const off = useSettings().value?.a2ui === false;
  const session = at?.id;
  const { drawing, rev, title, ask } = item;
  // Where it can be answered from: not a fork's copy, nor with no connection.
  const able = at && !at.offline && !item.inherited ? at.id : undefined;
  const key = JSON.stringify([session, drawing]);
  const { answer, send, retry, edit } = useAnswering({ draftKey: key, answer: item.answer, run: at && !item.inherited ? run : undefined });
  const [broken, setBroken] = useState(0);
  const [filled, setFilled] = useState<{ rev: number; values: DrawValue[]; valid: boolean }>();
  const [missing, setMissing] = useState(false);
  // One seen while it's written is drawn in the frame it began in, also once done; any other loads its revision.
  const [live, setLive] = useState<"writing" | "done" | null>(rev === 0 ? "writing" : null);
  if (live === "writing" && rev > 0) setLive(rev === 1 && item.page !== undefined ? "done" : null);
  // An answer takes the page away: opened again once its row let the source go, it loads its revision.
  else if (live === "done" && (rev !== 1 || (answer && item.page === undefined))) setLive(null);
  const [begun, setBegun] = useState(false);
  const src = `mockup://${session}/${drawing}/${live ? "live" : rev}`;
  const [large, setLarge] = useState(false);
  if (answer && large) setLarge(false);
  const hold = useContext(KeptHold);
  const frame = useRef<HTMLIFrameElement>(null);

  const box = useRef<HTMLDivElement>(null);
  const state = answer?.state;
  const was = useRef(state);
  // Sending, trying again and editing each take away the button just pressed: its focus goes to what took its place.
  useEffect(() => {
    if (was.current !== state && (!state || state === "sending") && document.activeElement === document.body) box.current?.focus({ preventScroll: true });
    was.current = state;
  }, [state]);

  if (answer) {
    const rows = (answer.values ?? []).map(({ label, name, value }) => ({ label: label || name, value: value || D.blank }));
    return <AnsweredCard ref={box} title={title} rows={rows} answer={answer} onRetry={retry} onEdit={edit} />;
  }
  if (item.failed || (rev > 0 && broken === rev)) return off && rev === 0 ? null : <Failed item={item} session={able} />;
  // Turned off while one was being drawn: nothing new shows.
  if ((rev === 0 || !session) && off) return null;

  const fail = (error: string) => {
    setBroken(rev);
    if (able) void run(drawFailedArgs(able, drawing, rev, error));
  };
  const onSaid = (said: FromPage) => {
    if (said.type === "error") fail(said.message);
    else if (said.type === "height") setBegun(true);
    else if (said.type === "values") {
      setFilled({ rev, values: said.values, valid: said.valid });
      if (said.valid) setMissing(false);
    } else if (said.type === "ask" && able) void pressedIn(frame.current).then((pressed) => pressed && void sendMessage(daemonRun, able, said.text));
    else if (said.type === "picture") void pressedIn(frame.current).then((pressed) => pressed && viewImage(said.images, said.at));
  };
  const now = filled?.rev === rev ? filled : undefined;
  const submit = () => {
    if (!able || !now) return;
    if (!now.valid) {
      setMissing(true);
      return tell(frame.current, { type: "check" });
    }
    const id = crypto.randomUUID();
    setLarge(false);
    send?.({ id, kind: "answered", values: now.values, args: drawAnswerArgs(able, drawing, now.values, id) });
  };
  const skip = () => {
    const id = crypto.randomUUID();
    setLarge(false);
    if (able) send?.({ id, kind: "skipped", args: drawSkipArgs(able, drawing, id) });
  };
  let foot: ReactNode = null;
  if (ask && able) {
    foot = (
      <div className="flex min-w-0 items-center gap-1">
        <Button className="max-w-full" disabled={!now} onClick={submit}>{ask}</Button>
        <Button variant="ghost" className="text-muted-foreground" onClick={skip}>{D.skip}</Button>
      </div>
    );
  } else if (ask && !item.inherited) foot = <p className="text-sm text-muted-foreground">{D.reconnect}</p>;
  const error = missing ? <ErrorLine error={D.required} /> : null;
  const show = (open: boolean) => {
    hold();
    setLarge(open);
  };
  const expand = rev === 0 ? begun && <span role="status" className="shimmer text-sm text-muted-foreground">{D.making}</span> : (
    <Button variant="ghost" size="xs" className="-me-2 text-muted-foreground" onClick={() => show(true)}><Expand />{D.large}</Button>
  );
  const page = !session ? <Room /> : (
    <DrawingFrame key={live ? "live" : rev} ref={frame} src={src} title={title} keptBy={key} locked={Boolean(ask && item.inherited)} large={large} foot={(error || foot) && <>{error}{foot}</>} live={live} written={item.page} onClose={() => show(false)} onSaid={onSaid} onSilent={() => fail(D.silent)} />
  );
  if (!ask) {
    return (
      <div className="py-1.5 text-chat">
        <section aria-label={title} className="flex w-full min-w-0 flex-col gap-2.5">
          <div className="flex items-start gap-4">
            <h3 className="min-w-0 flex-1 text-base font-medium wrap-anywhere text-chat-foreground">{title}</h3>
            {expand}
          </div>
          {page}
        </section>
      </div>
    );
  }
  return (
    <div ref={box} tabIndex={-1} role="group" aria-label={title} className="min-w-0 outline-none">
      <SettingsCard padded split={false}>
        <div className="flex items-start gap-4">
          <h4 className="min-w-0 flex-1 text-base font-medium wrap-anywhere">{title}</h4>
          {expand}
        </div>
        {page}
        {error}
        {rev > 0 && foot}
      </SettingsCard>
    </div>
  );
}
