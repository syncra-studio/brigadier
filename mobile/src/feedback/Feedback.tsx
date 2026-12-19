// Send feedback, as the desktop's bar (feedback/{bar,state}.tsx): one field, the screen's screenshot to mark up and
// the diagnostics going with it, then Send: a likely duplicate to add to or post apart from, GitHub's sign-in the first
// time, and how it went, all in this sheet. Closed while it's on its way, it goes on and opens again where it is.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as Clipboard from "expo-clipboard";
import { Linking, Platform, Pressable, Text, View } from "react-native";
import type Svg from "react-native-svg";
import type { Frame } from "../../../app/shared/client";
import {
  chosenDraft,
  diagnostics,
  evidenceNames,
  going,
  handoffMessage,
  issueOf,
  type Phase,
  prepare,
  publish,
  redact,
  sendWords,
  sentPhase,
  shotFailed,
  whereOf,
  WRITE,
  type Evidence,
  type EvidenceName,
  type Mark,
  type Posted,
  type PublicDraft,
  type Snapshot,
} from "../../../app/shared/feedback";
import { store } from "../../../app/shared/store";
import Link from "../../modules/link";
import { signed } from "../act/act";
import { CopyButton, DialogButton } from "../Button";
import { haptic } from "../haptics";
import { forMac } from "../compose/state";
import { Input, Segmented, Switch } from "../kit";
import { linkOf, macNow } from "../link";
import { refusal } from "../powers/powers";
import { Sheet } from "../sheets/Sheet";
import { color, space } from "../theme";
import { Markup } from "./Markup";

type Capture = { mac: string; session?: string; where: string; actions: string; shot: Snapshot | null; notice: string; /** Closed while on its way: kept, and shown again by the next Send feedback. */ hidden?: boolean };
const capture = store<Capture | null>(null);
const recent: { mac: string; name: string; at: number }[] = [];
export function recordFeedbackScreen(name: string) {
  const mac = macNow(),
    prev = recent.at(-1);
  if (prev?.mac === mac && prev.name === name) return;
  recent.push({ mac, name, at: Date.now() });
  if (recent.length > 12) recent.shift();
}
let capturing = false;
export async function openFeedback(where = "Computers", session?: string) {
  const now = capture.get();
  if (now?.hidden) return capture.set({ ...now, hidden: false });
  if (capturing || now) return;
  capturing = true;
  try {
    const mac = macNow();
    const actions = recent
      .filter((a) => a.mac === mac && Date.now() - a.at < 600_000)
      .map((a) => new Date(a.at).toLocaleTimeString() + "  " + a.name)
      .join("\n");
    let shot: Snapshot | null = null,
      notice = "";
    try {
      shot = (await Link.feedbackScreenshot?.()) ?? null;
    } catch {}
    if (!shot) notice = "The phone screenshot is unavailable.";
    if (mac === macNow()) capture.set({ mac, where, session, actions, shot, notice });
  } finally {
    capturing = false;
  }
}

function runner(mac: string) {
  return async (args: string[]) => {
    if (mac !== macNow()) throw new Error("Return to this computer to finish sending.");
    let reply: Frame;
    if (args[1] === "account" || (args[1] === "sign-in" && args[2] === "cancel")) reply = await forMac(mac).run(args);
    else if (args[1] === "sign-in" && args[2] === "wait")
      reply = await new Promise<Frame>((done) => linkOf(mac).request({ op: "run", args }, done, 16 * 60_000));
    else reply = await signed(args, args[1] === "prepare" ? 16 * 60_000 : 120_000);
    if (!reply.ok) throw new Error(refusal(reply));
    return reply;
  };
}

export function Feedback() {
  const current = useSyncExternalStore(capture.subscribe, capture.get);
  return current ? <Desk current={current} /> : null;
}

const SENT_MS = 4000;
/** A diagnostic in a few words: its one line, else how many lines it has. */
const sumOf = (text: string) => {
  const lines = text.split("\n").filter(Boolean);
  return lines.length === 1 ? lines[0]! : `${lines.length} lines`;
};

function Desk({ current }: { current: Capture }) {
  const { mac, session } = current;
  const [shot, setShot] = useState(current.shot);
  const [imageReady, setImageReady] = useState(false);
  const [note, setNote] = useState("");
  const [marks, setMarks] = useState<Mark[]>([]),
    svg = useRef<Svg | null>(null);
  const [extras, setExtras] = useState<Evidence>({}),
    [ready, setReady] = useState(false),
    [notice, setNotice] = useState(current.notice);
  const [left, setLeft] = useState<EvidenceName[]>([]);
  const [shown, show] = useState<EvidenceName | null>(null);
  const [add, setAdd] = useState(true);
  const [phase, setPhase] = useState<Phase>(WRITE);
  const [copied, setCopied] = useState("");
  const picture = useRef<string | null>(null);
  const stopped = useRef(false);
  const run = runner(mac);
  useEffect(() => {
    let live = true;
    void runner(mac)(["feedback", "context", ...(session ? [session] : [])])
      .then(
        (r) => {
          if (live) setExtras(diagnostics(r));
        },
        () => {
          if (live) setNotice([current.notice, "Computer diagnostics are unavailable."].filter(Boolean).join(" "));
        },
      )
      .finally(() => {
        if (live) setReady(true);
      });
    return () => {
      live = false;
    };
  }, [mac, session, current.notice]);
  const evidence: Evidence = {
    ...extras,
    "System details": [`iOS ${Platform.Version}`, extras["System details"]].filter(Boolean).join(" · "),
    Location: whereOf(current.where, marks),
    "Recent actions": current.actions,
  };
  // The diagnostics as they are when it posts: some may come in while it checks.
  const latest = useRef({ evidence, left });
  latest.current = { evidence, left };
  const names = evidenceNames.filter((name) => name !== "Screenshot" && evidence[name]);
  const busy = going(phase);
  const hidden = () => capture.get()?.hidden === true;
  const close = () => capture.set(null);
  // Asking or failed while closed: the sheet opens again to say so, the note kept.
  const reveal = (next: Phase) => {
    setPhase(next);
    const now = capture.get();
    if (now?.hidden) capture.set({ ...now, hidden: false });
  };
  const flatten = (view: Svg | null, of: Snapshot) =>
    new Promise<string>((resolve, reject) => {
      if (!view) return reject(new Error("The screenshot is still loading."));
      const timer = setTimeout(() => reject(new Error("Couldn’t prepare the screenshot. Try again.")), 10_000);
      view.toDataURL(
        (data) => {
          clearTimeout(timer);
          data ? resolve(data.replace(/\s/g, "")) : reject(new Error("Couldn’t prepare the screenshot."));
        },
        { width: of.width, height: of.height },
      );
    });
  const copy = async (text?: string | null) => {
    if (text) {
      if (!(await Clipboard.setStringAsync(text))) throw new Error("Couldn’t copy the report text.");
    } else {
      if (!picture.current) throw new Error("The screenshot is unavailable.");
      await Clipboard.setImageAsync(picture.current);
    }
  };
  /** Send: checks for the same report, asks GitHub's sign-in the first time, then posts. */
  const send = async (withoutShot = false) => {
    if (!note.trim() || busy) return;
    const using = withoutShot ? null : shot;
    if (withoutShot) setShot(null);
    stopped.current = false;
    try {
      // Drawn now, while the sheet shows it: it may be closed before it posts.
      const png = using ? await flatten(svg.current, using) : null;
      picture.current = png;
      let draft: PublicDraft;
      if (phase.at === "duplicate") draft = chosenDraft(phase.draft, add);
      else {
        setPhase({ at: "busy", words: "Checking GitHub for the same report…" });
        const prepared = await prepare(run, "", note, !!using);
        draft = prepared.drafts[0]!;
        if (using && prepared.screenshotNotice) return reveal({ at: "error", why: prepared.screenshotNotice, withoutShot: true });
        if (draft.duplicate) return (setAdd(true), reveal({ at: "duplicate", draft }));
      }
      const posting: Phase = { at: "busy", words: "Posting to GitHub…" };
      setPhase(posting);
      let posted: Posted[] = [];
      await publish(run, {
        drafts: [draft],
        evidence: latest.current.evidence,
        included: evidenceNames.filter((name) => !latest.current.left.includes(name)),
        png,
        posted,
        onPosted: (done) => (posted = done),
        onCode: (code) => (code ? reveal({ at: "signin", ...code }) : setPhase(posting)),
        onBrowser: async (r) => {
          if (r.text || png) await copy(r.text);
          // GitHub’s www redirect keeps the query and opens in the system browser even with GitHub Mobile installed.
          await Linking.openURL(r.url.replace("https://github.com/", "https://www.github.com/"));
        },
      });
      haptic.success();
      const result = posted[0]!;
      if (result.browser) return reveal({ at: "handoff", posted: result, duplicate: draft.duplicate });
      if (hidden()) return close();
      const sent = sentPhase(result.url, draft);
      setPhase(sent);
      setTimeout(() => capture.get() === current && close(), SENT_MS);
    } catch (e) {
      // Sign-in cancelled: back to the note, quietly.
      if (stopped.current) return setPhase(WRITE);
      haptic.error();
      const why = redact(e instanceof Error ? e.message : String(e));
      reveal({ at: "error", why, withoutShot: shotFailed(why, !!using) });
    }
  };
  const stop = () => {
    stopped.current = true;
    void run(["feedback", "sign-in", "cancel"]).catch(() => {});
  };
  const copyAgain = (text?: string | null) =>
    void copy(text).then(
      () => setCopied(text ? "Text copied." : "Screenshot copied."),
      (e) => setCopied(redact(e instanceof Error ? e.message : String(e))),
    );
  const ink = { color: color.foreground },
    muted = { color: color.mutedForeground };
  if (current.hidden) return null;
  return (
    <Sheet
      title="Send feedback"
      // On its way or asking, it's kept for the next Send feedback; else closing drops it.
      onClose={() => (busy || phase.at === "duplicate" || phase.at === "handoff" ? capture.set({ ...current, hidden: true }) : close())}
    >
      <View style={{ gap: space(3) }}>
        {phase.at === "sent" ? (
          <>
            <Text accessibilityRole="header" style={ink}>{`${phase.added ? "Added to" : "Sent ·"} #${issueOf(phase.url)}`}</Text>
            <Text style={muted}>{phase.title}</Text>
            <DialogButton title="Open" variant="soft" onPress={() => void Linking.openURL(phase.url)} />
            <DialogButton title="Done" onPress={close} />
          </>
        ) : (
          <>
            {(notice && <Text style={muted}>{notice}</Text>) || null}
            <Input label="Feedback" placeholder="What happened, or what would you like?" multiline value={note} editable={!busy} maxLength={8000} onChange={(text) => (setNote(text), phase.at === "duplicate" && setPhase(WRITE))} />
            {shot ? (
              <View pointerEvents={busy ? "none" : "auto"} style={{ gap: space(2) }}>
                <Markup shot={shot} marks={marks} svg={svg} onImageLoad={() => setImageReady(true)} add={(m) => setMarks((old) => [...old, m])} undo={() => setMarks((old) => old.slice(0, -1))} />
                <DialogButton title="Remove screenshot" variant="soft" disabled={busy} onPress={() => (setShot(null), setMarks([]))} />
              </View>
            ) : null}
            <Text style={muted}>Everything that leaves this computer with your note. Paths, emails and keys are hidden.</Text>
            {names.map((name) => (
              <View key={name}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 44 }}>
                  <Pressable accessibilityRole="button" accessibilityLabel={`${name}, show what's sent`} style={{ flex: 1 }} onPress={() => show(shown === name ? null : name)}>
                    <Text style={ink}>{name}</Text>
                    <Text style={muted} numberOfLines={1}>{sumOf(evidence[name]!)}</Text>
                  </Pressable>
                  <Switch label={name} on={!left.includes(name)} disabled={busy} onChange={(on) => setLeft((old) => (on ? old.filter((n) => n !== name) : [...old, name]))} />
                </View>
                {shown === name ? <Text selectable style={muted}>{redact(evidence[name]!)}</Text> : null}
              </View>
            ))}
            {!ready ? <Text style={muted}>Loading diagnostics…</Text> : null}
            {phase.at === "duplicate" && (
              <>
                <Text style={ink}>
                  {"Looks like "}
                  <Text style={{ color: color.link }} accessibilityRole="link" onPress={() => phase.draft.duplicate_url && void Linking.openURL(phase.draft.duplicate_url)}>{`#${phase.draft.duplicate}`}</Text>
                </Text>
                {phase.draft.duplicate_title ? <Text style={muted} numberOfLines={1}>{phase.draft.duplicate_title}</Text> : null}
                <Segmented label="Where it goes" value={add ? "add" : "new"} onChange={(pick) => setAdd(pick === "add")} options={[{ value: "add", label: "Add yours there" }, { value: "new", label: "Post as new" }]} />
              </>
            )}
            {phase.at === "signin" && (
              <>
                <Text style={ink}>Sign in to GitHub to post it</Text>
                <Text style={muted}>Once on this computer. Enter the code on GitHub; your note waits here and goes by itself.</Text>
                <Text selectable style={ink}>{phase.code}</Text>
                <CopyButton text={phase.code} copied="Code copied" size="code" />
                <DialogButton title="Open GitHub" onPress={() => void Linking.openURL(phase.url)} />
                <DialogButton title="Cancel" variant="soft" onPress={stop} />
              </>
            )}
            {phase.at === "handoff" && (
              <>
                <Text accessibilityRole="header" style={ink}>Finish it on GitHub</Text>
                <Text style={ink}>{handoffMessage(phase.posted, phase.duplicate, !!picture.current)}</Text>
                {phase.posted.text ? <DialogButton variant="soft" title="Copy text" onPress={() => copyAgain(phase.posted.text)} /> : null}
                {picture.current ? <DialogButton variant="soft" title="Copy screenshot" onPress={() => copyAgain()} /> : null}
                {copied ? <Text accessibilityLiveRegion="polite" style={muted}>{copied}</Text> : null}
                <DialogButton title="Done" onPress={close} />
              </>
            )}
            {phase.at === "busy" ? <Text style={muted}>{`${phase.words} Close this, it keeps going.`}</Text> : null}
            {phase.at === "error" ? <Text accessibilityRole="alert" style={{ color: color.destructive }}>{`${phase.why} Your note is kept.`}</Text> : null}
            {phase.at === "handoff" || phase.at === "signin" ? null : (
              <>
                <DialogButton title={sendWords(phase, add)} busy={busy} disabled={busy || !note.trim() || (!!shot && !imageReady)} onPress={() => void send(phase.at === "error" && phase.withoutShot)} />
                <Text style={muted}>{shot ? "Posts a public issue on GitHub, screenshot included" : "Posts a public issue on GitHub"}</Text>
              </>
            )}
          </>
        )}
      </View>
    </Sheet>
  );
}
