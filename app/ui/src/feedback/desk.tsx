import { useRef, useState } from "react";
import {
  evidenceNames,
  browserNotice,
  handoffMessage,
  prepare,
  publish,
  publicSections,
  redact,
  type EvidenceName,
  type PublicDraft,
  type Posted,
  type Runner,
  type Mark,
} from "../../../shared/feedback";
import { Button } from "../components/button";
import { CheckboxRow } from "../components/checkbox-row";
import { ArrowRight, Bug, FileDocument, FileImage, Folder, Paperclip, Pencil, ShieldTerminal, X } from "../icons";
import { Camera } from "../icons/browser";
import { History } from "../icons/note";
import { Markup, pngOf } from "./markup";
import type { Capture } from "./state";

type Phase = "draw" | "write" | "review" | "sent";
const timeOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
export function ScreenshotDesk({
  capture,
  run,
  openUrl,
  close,
  onBusy,
}: {
  capture: Capture;
  run: Runner;
  openUrl: (url: string) => void;
  close: () => void;
  onBusy?: (busy: boolean) => void;
}) {
  const [phase, go] = useState<Phase>("draw");
  const [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [marks, setMarks] = useState<Mark[]>([]);
  const [included, include] = useState<EvidenceName[]>([...evidenceNames]);
  const [browserAttachment, setBrowserAttachment] = useState(false);
  const [copied, setCopied] = useState("");
  const [screenshotNotice, setScreenshotNotice] = useState("");
  const [drafts, setDrafts] = useState<PublicDraft[]>([]),
    [image, setImage] = useState<string | null>(null);
  const [posted, setPosted] = useState<Posted[]>([]),
    [busy, working] = useState(""),
    [error, failed] = useState("");
  const attachmentWarning = included.includes("Screenshot") ? screenshotNotice : "";
  const [code, signIn] = useState<{ code: string; url: string } | null>(null);
  const lock = useRef(false);
  const { shot, actions } = capture;
  const where = [capture.where, marks.filter((m) => m.tool === "Point").at(-1)?.label].filter(Boolean).join(" › ");
  const evidence = { ...capture.evidence, Location: where, "Recent actions": actions.map((a) => timeOf(a.at) + "  " + a.name).join("\n") };
  const [frozen, freeze] = useState(evidence);
  const canReview = Boolean(title.trim() && body.trim() && !capture.loading);
  const work = async (label: string, fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    onBusy?.(true);
    working(label);
    failed("");
    try {
      await fn();
    } catch (e) {
      failed(e instanceof Error ? e.message : String(e));
    } finally {
      lock.current = false;
      onBusy?.(false);
      working("");
    }
  };
  const review = () =>
    work("Preparing public preview…", async () => {
      const png = shot ? await pngOf(shot, marks) : null;
      const next = await prepare(run, title, body, !!shot);
      setScreenshotNotice(next.screenshotNotice);
      setBrowserAttachment(next.browserAttachment);
      freeze(evidence);
      setImage(png);
      setDrafts(next.drafts);
      go("review");
    });
  const handoff = posted.at(-1);
  const png = image?.split(",")[1] ?? null;
  const copy = async (text?: string | null, url?: string) => {
    if (!window.brigadier?.copyFeedback) throw new Error("Reopen Send feedback in the updated desktop app.");
    if (text) await window.brigadier.copyFeedback({ text }, url);
    else if (png) await window.brigadier.copyFeedback({ png }, url);
    else throw new Error("The reviewed picture is unavailable.");
  };
  const copyAgain = (text?: string | null) =>
    work("Copying…", async () => {
      await copy(text);
      setCopied(text ? "Text copied." : "Picture copied.");
    });
  const post = () =>
    work("Posting to GitHub…", async () => {
      await publish(run, {
        drafts,
        evidence: frozen,
        included,
        png,
        posted,
        onPosted: setPosted,
        onCode: signIn,
        onBrowser: async (r) => {
          await copy(r.text, r.url);
          setCopied("");
        },
      });
      go("sent");
    });
  const change = (p: Phase) => {
    if (busy || posted.length) return;
    if (p === "review" && phase !== "review") {
      if (canReview) void review();
      return;
    }
    failed("");
    go(p);
  };
  const editor = (
    <div className="fields">
      <label>
        Issue title
        <input maxLength={200} value={title} placeholder="A short title" onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        What happened?
        <textarea rows={3} value={body} maxLength={8000} placeholder="What went wrong, or what would you like?" onChange={(e) => setBody(e.target.value)} />
      </label>
    </div>
  );
  const timeline = actions.length ? (
    <ol className="timeline">
      {actions.map((a, i) => (
        <li key={i}>
          <time>{timeOf(a.at)}</time>
          <span>{a.name}</span>
        </li>
      ))}
    </ol>
  ) : (
    <p>No recent actions captured.</p>
  );
  const context = (
    <>
      <div className="details">
        <h3>Selected location</h3>
        <p>{where}</p>
      </div>
      <div className="details">
        <h3>Recent actions</h3>
        {timeline}
      </div>
    </>
  );
  const reviewButton = (
    <Button disabled={!canReview || !!busy} onClick={() => void review()}>
      Review public issue <ArrowRight />
    </Button>
  );
  const drawing = (
    <div className="desk">
      <section className="canvas">
        <div className="canvas-head">
          <span>
            <Camera />
            Window screenshot
          </span>
          <span>{timeOf(capture.time)}</span>
        </div>
        <div className="canvas-body">
          {shot ? (
            <Markup shot={shot} marks={marks} add={(m) => setMarks((old) => [...old, m])} undo={() => setMarks((old) => old.slice(0, -1))} />
          ) : (
            <p>Screenshot unavailable</p>
          )}
        </div>
      </section>
      <aside className="inspector">
        <div className="section-label">
          <FileDocument />
          Report details
        </div>
        {editor}
        {context}
        <div className="inspector-end">{reviewButton}</div>
      </aside>
    </div>
  );
  const writing = (
    <>
      <div className="write">
        <div className="write-main">
          {editor}
          {shot && (
            <div className="shot-attachment">
              <img className="thumb" src={shot.image} alt="Window screenshot" />
              <div>
                <strong>Window screenshot</strong>
                <span>{marks.length} marks</span>
              </div>
              <Button variant="outline" size="sm" onClick={() => change("draw")}>
                Mark up
              </Button>
            </div>
          )}
        </div>
        <aside className="write-context">
          <div className="section-label">
            <History />
            Report context
          </div>
          {context}
        </aside>
      </div>
      <footer className="sheet-footer">
        <span>
          <ShieldTerminal />
          Review before posting publicly.
        </span>
        {reviewButton}
      </footer>
    </>
  );
  const selections = (
    <div className="selection-list">
      {evidenceNames
        .filter((k) => k !== "Error shown" || frozen[k])
        .map((k) => (
          <CheckboxRow
            key={k}
            label={k}
            checked={included.includes(k)}
            disabled={!!busy || !!posted.length || (k === "Screenshot" ? !image : !frozen[k])}
            note={k === "Screenshot" ? !image && "Unavailable" : !frozen[k] && "No entries"}
            onCheckedChange={(on) => include((old) => (on ? [...old, k] : old.filter((v) => v !== k)))}
          />
        ))}
    </div>
  );
  const preview = (
    <div className="review-grid">
      <article className="issue">
        {drafts.map((d, i) => (
          <section key={i}>
            <div className="repo">
              <Folder />
              syncra-studio / brigadier <span>Public</span>
            </div>
            <div className="issue-heading">
              <h2>{d.title}</h2>
              <Button variant="ghost" size="sm" disabled={!!posted.length} onClick={() => change("write")}>
                <Pencil />
                Edit
              </Button>
            </div>
            {d.duplicate && <p>Comment on issue #{d.duplicate}</p>}
            <p className="issue-copy">{d.body}</p>
            {image && included.includes("Screenshot") && (
              <section className="issue-image">
                <div className="section-label">
                  <FileImage />
                  Annotated screenshot
                  <Button variant="ghost" size="xs" disabled={!!posted.length} onClick={() => change("draw")}>
                    Edit markup
                  </Button>
                </div>
                <img src={image} alt="Annotated screenshot" />
              </section>
            )}
            {publicSections(frozen, included).map(({ name, text }) => (
              <section className="public-row" key={name}>
                <h3>{name}</h3>
                <pre>{text}</pre>
              </section>
            ))}
          </section>
        ))}
      </article>
      <aside className="review-options">
        <div className="section-label">
          <Paperclip />
          Include in public issue
        </div>
        {selections}
        {browserAttachment && included.includes("Screenshot") && <p>{browserNotice(drafts)}</p>}
        {attachmentWarning && <p role="alert">{attachmentWarning}</p>}
        <div className="privacy">
          <ShieldTerminal />
          <p>Check the redacted text and screenshot before posting.</p>
        </div>
        {posted.length > 0 && (
          <p>
            {posted.length} of {drafts.length} posted.
          </p>
        )}
        <Button disabled={!!busy || !!attachmentWarning} onClick={() => void post()}>
          {drafts.length > 1 ? "Post public reports" : "Post public issue"} <ArrowRight />
        </Button>
      </aside>
    </div>
  );
  return (
    <section className="feedback-desk">
      <div className="workspace">
        <header className="top">
          <div className="identity">
            <span className="head-icon">
              <Bug />
            </span>
            <h1>Send feedback</h1>
          </div>
          <nav aria-label="Feedback steps">
            {phase !== "sent" &&
              (["draw", "write", "review"] as const).map((p, i) => (
                <Button
                  key={p}
                  variant="ghost"
                  size="sm"
                  disabled={!!busy || !!posted.length || (p === "review" && !canReview)}
                  aria-current={p === phase ? "step" : undefined}
                  onClick={() => change(p)}
                >
                  {["Screenshot", "Details", "Public review"][i]}
                </Button>
              ))}
            <Button size="icon-sm" variant="ghost" aria-label="Close" disabled={!!busy} onClick={close}>
              <X />
            </Button>
          </nav>
        </header>
        {capture.loading && (
          <p role="status" className="context-notice">
            Loading diagnostics…
          </p>
        )}
        {capture.notice && <p className="context-notice">{capture.notice}</p>}
        <fieldset disabled={!!busy} inert={!!busy}>
          {phase === "draw" ? (
            drawing
          ) : phase === "write" ? (
            writing
          ) : phase === "review" ? (
            preview
          ) : (
            <div className="write-main">
              {handoff?.browser ? (
                <>
                  <h2>Finish on GitHub</h2>
                  <p>{handoffMessage(handoff, drafts[posted.length - 1].duplicate)}</p>
                  {handoff.text && (
                    <Button variant="outline" onClick={() => void copyAgain(handoff.text)}>
                      Copy text again
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => void copyAgain()}>
                    {handoff.text ? "Copy picture" : "Copy again"}
                  </Button>
                  {copied && <p role="status">{copied}</p>}
                  {posted.length < drafts.length ? <Button onClick={() => void post()}>Open next report</Button> : <Button onClick={close}>Done</Button>}
                </>
              ) : (
                <>
                  <h2>Feedback posted</h2>
                  {posted.map(
                    (r, i) =>
                      !r.browser && (
                        <div key={r.url}>
                          <Button variant="link" onClick={() => openUrl(r.url)}>
                            {drafts[i].title} ↗
                          </Button>
                          {r.warning && <p role="alert">{redact(r.warning)}</p>}
                        </div>
                      ),
                  )}
                  <Button onClick={close}>Done</Button>
                </>
              )}
            </div>
          )}
        </fieldset>
        {busy && (
          <p className="context-notice" role="status">
            {busy}
          </p>
        )}
        {code && (
          <div className="sheet-footer">
            Enter {code.code} on GitHub.<Button onClick={() => openUrl(code.url)}>Open GitHub</Button>
            <Button variant="ghost" onClick={() => void run(["feedback", "sign-in", "cancel"]).catch((e) => failed(String(e)))}>
              Cancel
            </Button>
          </div>
        )}
        {error && (
          <p className="context-notice" role="alert">
            {redact(error)}
          </p>
        )}
      </div>
    </section>
  );
}
