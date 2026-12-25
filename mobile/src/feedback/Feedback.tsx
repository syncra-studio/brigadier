// Send feedback, as the desktop's bar (feedback/{bar,state}.tsx): one field, the screen's screenshot to mark up and
// the diagnostics going with it, then Send: a likely duplicate to add to or post apart from, GitHub's sign-in the first
// time, and how it went, all in this sheet. Closed while it's on its way, it goes on and opens again where it is.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as Clipboard from "expo-clipboard";
import { Linking, Platform, Pressable, Text, View } from "react-native";
import type Svg from "react-native-svg";
import type { Frame } from "../../../app/shared/client";
import {
  diagnostics,
  evidenceLabel,
  evidenceNames,
  going,
  handoffMessage,
  issueOf,
  notSent,
  type Phase,
  redact,
  sendReport,
  sendWords,
  stopSignIn,
  whereOf,
  WRITE,
  type Evidence,
  type EvidenceName,
  type Mark,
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

type Capture = { mac: string; session?: string; where: string; actions: string; shot: Snapshot | null; notice: string; phase: Phase; /** Closed while on its way: kept, and shown again by the next Send feedback. */ hidden?: boolean };
const capture = store<Capture | null>(null);
const patch = (next: Partial<Capture>) => capture.set(capture.get() && { ...capture.get()!, ...next });
const close = () => capture.set(null);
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
  if (now?.hidden) return patch({ hidden: false });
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
    if (mac === macNow()) capture.set({ mac, where, session, actions, shot, notice, phase: WRITE });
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
  const { mac, session, phase } = current;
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
  const [copied, setCopied] = useState("");
  const picture = useRef<string | null>(null);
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
  const latest = useRef({ note, evidence, left });
  latest.current = { note, evidence, left };
  const names = evidenceNames.filter((name) => name !== "Screenshot" && evidence[name]);
  const busy = going(phase);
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
  /** Read from the store, not this render: a second tap finds the first on its way. */
  const send = () =>
    void sendReport(run, {
      now: () => ({ ...latest.current, phase: capture.get()?.phase ?? WRITE }),
      // Drawn at once, while the sheet shows it: it may be closed before it posts.
      draw: async (drop) => {
        if (drop) setShot(null);
        return (picture.current = drop || !shot ? null : await flatten(svg.current, shot));
      },
      show: (next, open) => {
        if (next.at === "sent" || next.at === "handoff") haptic.success();
        if (next.at === "sent" && capture.get()?.hidden) return close();
        patch({ phase: next, ...(open && { hidden: false }) });
        if (next.at === "sent") setTimeout(() => capture.get()?.phase === next && close(), SENT_MS);
      },
      failed: (next) => {
        haptic.error();
        patch({ phase: next, hidden: false });
      },
      browser: async (r) => {
        if (r.text || picture.current) await copy(r.text);
        // GitHub’s www redirect keeps the query and opens in the system browser even with GitHub Mobile installed.
        await Linking.openURL(r.url.replace("https://github.com/", "https://www.github.com/"));
      },
    });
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
      onClose={() => (busy || phase.at === "duplicate" || phase.at === "handoff" ? patch({ hidden: true }) : close())}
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
            <Input label="Feedback" placeholder="What happened, or what would you like?" multiline value={note} editable={!busy} maxLength={8000} onChange={(text) => (setNote(text), phase.at === "duplicate" && patch({ phase: WRITE }))} />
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
                  <Pressable accessibilityRole="button" accessibilityLabel={`${evidenceLabel(name)}, show what's sent`} style={{ flex: 1 }} onPress={() => show(shown === name ? null : name)}>
                    <Text style={ink}>{evidenceLabel(name)}</Text>
                    <Text style={muted} numberOfLines={1}>{sumOf(evidence[name]!)}</Text>
                  </Pressable>
                  <Switch label={evidenceLabel(name)} on={!left.includes(name)} disabled={busy} onChange={(on) => setLeft((old) => (on ? old.filter((n) => n !== name) : [...old, name]))} />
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
                <Segmented label="Where it goes" value={phase.add ? "add" : "new"} onChange={(pick) => patch({ phase: { ...phase, add: pick === "add" } })} options={[{ value: "add", label: "Add yours there" }, { value: "new", label: "Post as new" }]} />
              </>
            )}
            {phase.at === "signin" && (
              <>
                <Text style={ink}>Sign in to GitHub to post it</Text>
                <Text style={muted}>Once on this computer. Enter the code on GitHub; your note waits here and goes by itself.</Text>
                <Text selectable style={ink}>{phase.code}</Text>
                <CopyButton text={phase.code} copied="Code copied" size="code" />
                <DialogButton title="Open GitHub" onPress={() => void Linking.openURL(phase.url)} />
                <DialogButton title="Cancel" variant="soft" onPress={() => stopSignIn(run)} />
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
            {phase.at === "error" ? <Text accessibilityRole="alert" style={{ color: color.destructive }}>{notSent(phase.why)}</Text> : null}
            {phase.at === "handoff" || phase.at === "signin" ? null : (
              <>
                <DialogButton title={sendWords(phase)} busy={busy} disabled={busy || !note.trim() || (!!shot && !imageReady)} onPress={send} />
                <Text style={muted}>{shot ? "Posts a public issue on GitHub, screenshot included" : "Posts a public issue on GitHub"}</Text>
              </>
            )}
          </>
        )}
      </View>
    </Sheet>
  );
}
