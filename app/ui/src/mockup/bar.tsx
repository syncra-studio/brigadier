// The slim bar over a mockup variant's browser tab [D2055, D2066]: what its own agent does now, a note on this variant
// with Send, which redraws only it [D2070], and Use with the Build confirm, which has its agent wire it in [D2068].
import { useRef, useState } from "react";

import { Button } from "../components/button";
import { Input } from "../components/input";
import { showToast } from "../components/toast";
import { CheckCircle, Spinner } from "../icons";
import { openReview } from "../panel/open";
import { daemonRun, failure } from "../session/composer";
import { openTab, type Tab } from "../shell/tab-store";
import { drawn, statusOf } from "../../../shared/mockup";
import { useDrawingCursor } from "./cursor";
import { poll, useMockup } from "./live";

const SPIN = "size-icon-sm shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none";

export function MockupBar({ owner, tab }: { owner: string; tab: Tab }) {
  const worker = tab.driver ?? "";
  const mockup = useMockup(tab.group ?? "", worker);
  const variant = mockup?.variants.find((v) => v.worker === worker);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  // A send's id, the same on its retries till one goes through.
  const cid = useRef<string | null>(null);
  const working = Boolean(variant && !variant.stopped && (variant.drawing || (mockup?.building && mockup.picked === variant.letter)));
  useDrawingCursor(tab.id, variant?.doing?.replace(/[.…]+$/, "") ?? `Drawing ${variant?.letter ?? ""}`, working);
  if (!mockup || !variant) return null;
  const { letter } = variant;
  // Its newest round, or the last it drew if its worker was stopped mid-redraw: the pick then goes to the lead.
  const usable = drawn(variant) && (variant.drawn || variant.stopped) && !mockup.building;
  const built = mockup.picked === letter && !mockup.building;

  // One message to this variant's agent, steered into its turn [D300]; a failure keeps the note to send again.
  const send = () => {
    if (!note.trim() || sending) return;
    setSending(true);
    cid.current ??= crypto.randomUUID();
    void daemonRun(["mockup", worker, "send", note, cid.current]).then((reply) => {
      setSending(false);
      if (reply.ok !== true) {
        // A refused send never went: its retry is a new one.
        if (reply.error === "refused") cid.current = null;
        return showToast(failure(reply), { tone: "error" });
      }
      cid.current = null;
      setNote("");
      poll(worker);
    });
  };
  // The pick goes to this variant's agent to wire in, the unsent note with it [D2068]; to the lead if it was stopped.
  const use = () => {
    setConfirm(false);
    void daemonRun(["mockup", worker, "use", note]).then((reply) => {
      if (reply.ok !== true) return showToast(failure(reply), { tone: "error" });
      setNote("");
      if (reply.message) showToast(String(reply.message));
      poll(worker);
    });
  };

  const others = mockup.variants.filter((v) => v.letter !== letter && drawn(v)).map((v) => v.letter);
  const status = statusOf(mockup, variant);
  return (
    <div data-slot="mockup-bar" className="flex h-panel-header shrink-0 items-center gap-2 border-b border-border bg-fill-subtle px-3 text-sm">
      {variant.drawing || (mockup.building && mockup.picked === letter) ? <Spinner className={SPIN} /> : built && <CheckCircle className="size-icon-sm shrink-0 text-success" />}
      <span role="status" className="min-w-0 shrink truncate text-muted-foreground">
        {status}
      </span>
      {confirm ? (
        <>
          <span className="min-w-0 flex-1 truncate">
            <b>Build {letter} for real?</b> Its code is wired into the app{others.length ? `; ${others.join(" and ")} ${others.length === 1 ? "isn't" : "aren't"} built` : ""}.
            {note.trim() ? " Your note goes with it." : ""}
          </span>
          <Button variant="outline" size="xs" onClick={() => setConfirm(false)}>
            Cancel
          </Button>
          <Button size="xs" autoFocus onClick={use}>
            Build {letter}
          </Button>
        </>
      ) : !mockup.picked ? (
        <>
          {variant.stopped ? <span className="flex-1" /> : <Input
            aria-label={`A note on ${letter}`}
            placeholder={`A note on ${letter}: what to change`}
            value={note}
            onValueChange={setNote}
            onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && send()}
            className="h-control-xs flex-1"
          />}
          {!variant.stopped && (
            <Button variant="outline" size="xs" disabled={!note.trim() || sending} onClick={send}>
              {sending ? "Sending…" : "Send"}
            </Button>
          )}
          <Button size="xs" disabled={!usable} onClick={() => setConfirm(true)}>
            Use {letter}
          </Button>
        </>
      ) : (
        <span className="flex-1" />
      )}
      {built && (
        <>
          <Button variant="link-blue" size="inline" onClick={() => openReview(owner)}>
            Open in Review
          </Button>
          {mockup.real && (
            <Button variant="soft" size="xs" onClick={() => mockup.real && openTab(owner, "browser", mockup.real)}>
              Open the real screen
            </Button>
          )}
        </>
      )}
    </div>
  );
}

/** A variant's tab before its agent serves its page: its screenshot once it has one, else its agent's step. */
export function MockupWaiting({ tab }: { tab: Tab }) {
  const mockup = useMockup(tab.group ?? "", tab.driver ?? "");
  const variant = mockup?.variants.find((v) => v.worker === tab.driver);
  if (variant?.shot) return <img src={variant.shot} alt={`Variant ${variant.letter}, its screenshot`} draggable={false} className="size-full object-contain object-top select-none" />;
  const doing = variant?.doing ? ` Now: ${variant.doing.replace(/[.…]+$/, "")}…` : "";
  return <p className="m-auto p-6 text-center text-sm text-muted-foreground">{variant ? `Variant ${variant.letter}'s page shows here once its agent serves it.${doing}` : "Its page shows here once its agent serves it."}</p>;
}
