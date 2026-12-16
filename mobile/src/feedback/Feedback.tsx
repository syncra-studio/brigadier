import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as Clipboard from "expo-clipboard";
import { Image, Linking, Platform, Text, View } from "react-native";
import type Svg from "react-native-svg";
import type { Frame } from "../../../app/shared/client";
import {
  diagnostics,
  browserNotice,
  handoffMessage,
  evidenceNames,
  publish,
  prepare,
  publicSections,
  redact,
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
import { Input, Switch } from "../kit";
import { linkOf, macNow } from "../link";
import { refusal } from "../powers/powers";
import { Sheet } from "../sheets/Sheet";
import { color, space } from "../theme";
import { Markup } from "./Markup";

type Capture = { mac: string; session?: string; where: string; actions: string; shot: Snapshot | null; notice: string };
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
  if (capturing || capture.get()) return;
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
function Desk({ current }: { current: Capture }) {
  const { shot, mac, session } = current;
  const [imageReady, setImageReady] = useState(false);
  const [title, setTitle] = useState(""),
    [body, setBody] = useState("");
  const [marks, setMarks] = useState<Mark[]>([]),
    svg = useRef<Svg | null>(null);
  const [extras, setExtras] = useState<Evidence>({}),
    [ready, setReady] = useState(false),
    [notice, setNotice] = useState(current.notice);
  const [browserAttachment, setBrowserAttachment] = useState(false);
  const [copied, setCopied] = useState("");
  const [screenshotNotice, setScreenshotNotice] = useState("");
  const [drafts, setDrafts] = useState<PublicDraft[]>([]),
    [results, setResults] = useState<Posted[]>([]),
    [png, setPng] = useState<string | null>(null);
  const [included, include] = useState<EvidenceName[]>([...evidenceNames]),
    [error, fail] = useState(""),
    [busy, working] = useState(""),
    lock = useRef(false);
  const attachmentWarning = included.includes("Screenshot") ? screenshotNotice : "";
  const [code, signIn] = useState<{ code: string; url: string } | null>(null);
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
  const where = [current.where, marks.filter((m) => m.tool === "Point").at(-1)?.label].filter(Boolean).join(" › ");
  const evidence: Evidence = {
    ...extras,
    "System details": [`iOS ${Platform.Version}`, extras["System details"]].filter(Boolean).join(" · "),
    Location: where,
    "Recent actions": current.actions,
  };
  const work = async (label: string, fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    working(label);
    fail("");
    try {
      await fn();
    } catch (e) {
      haptic.error();
      fail(redact(e instanceof Error ? e.message : String(e)));
    } finally {
      lock.current = false;
      working("");
    }
  };
  const review = () =>
    work("Preparing public preview…", async () => {
      let flattened: string | null = null;
      if (shot) {
        const view = svg.current;
        if (!view) throw new Error("The screenshot is still loading.");
        flattened = await new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Couldn’t prepare the screenshot. Try again.")), 10_000);
          view.toDataURL(
            (data) => {
              clearTimeout(timer);
              data ? resolve(data.replace(/\s/g, "")) : reject(new Error("Couldn’t prepare the screenshot."));
            },
            { width: shot.width, height: shot.height },
          );
        });
      }
      const next = await prepare(run, title, body, !!shot);
      setScreenshotNotice(next.screenshotNotice);
      setBrowserAttachment(next.browserAttachment);
      setPng(flattened);
      setDrafts(next.drafts);
    });
  const handoff = results.at(-1);
  const picture = included.includes("Screenshot") ? png : null;
  const copy = async (text?: string | null) => {
    if (text) {
      if (!(await Clipboard.setStringAsync(text))) throw new Error("Couldn’t copy the report text.");
    } else {
      if (!picture) throw new Error("The reviewed picture is unavailable.");
      await Clipboard.setImageAsync(picture);
    }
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
        evidence,
        included,
        png,
        posted: results,
        onPosted: setResults,
        onCode: signIn,
        onBrowser: async (r) => {
          if (r.text || picture) await copy(r.text);
          // GitHub’s www redirect keeps the query and opens in the system browser even with GitHub Mobile installed.
          await Linking.openURL(r.url.replace("https://github.com/", "https://www.github.com/"));
          setCopied("");
        },
      });
      haptic.success();
    });
  const done = drafts.length > 0 && results.length === drafts.length;
  const ink = { color: color.foreground },
    muted = { color: color.mutedForeground };
  return (
    <Sheet
      title="Send feedback"
      onClose={() => {
        if (!lock.current) capture.set(null);
      }}
    >
      <View style={{ gap: space(3) }}>
        {(notice && <Text style={muted}>{notice}</Text>) || null}
        {!drafts.length ? (
          <>
            <View pointerEvents={busy ? "none" : "auto"}>
              {shot && (
                <Markup
                  shot={shot}
                  marks={marks}
                  svg={svg}
                  onImageLoad={() => setImageReady(true)}
                  add={(m) => setMarks((old) => [...old, m])}
                  undo={() => setMarks((old) => old.slice(0, -1))}
                />
              )}
            </View>
            <Input label="Issue title" placeholder="A short title" value={title} editable={!busy} onChange={setTitle} maxLength={200} />
            <Input label="What happened?" multiline value={body} editable={!busy} onChange={setBody} maxLength={8000} />
            <Text style={muted}>Selected location</Text>
            <Text style={ink}>{where}</Text>
            {!!current.actions && (
              <>
                <Text style={muted}>Recent actions</Text>
                <Text style={ink}>{current.actions}</Text>
              </>
            )}
            <DialogButton
              title="Review public issue"
              disabled={!title.trim() || !body.trim() || !ready || (!!shot && !imageReady) || !!busy}
              onPress={() => void review()}
            />
          </>
        ) : handoff?.browser ? (
          <>
            <Text accessibilityRole="header" style={ink}>
              Finish on GitHub
            </Text>
            <Text style={ink}>{handoffMessage(handoff, drafts[results.length - 1].duplicate, !!picture)}</Text>
            {handoff.text && <DialogButton variant="soft" title="Copy text again" disabled={!!busy} onPress={() => void copyAgain(handoff.text)} />}
            {picture && <DialogButton variant="soft" title={handoff.text ? "Copy picture" : "Copy again"} disabled={!!busy} onPress={() => void copyAgain()} />}
            {!!copied && (
              <Text accessibilityLiveRegion="polite" style={muted}>
                {copied}
              </Text>
            )}
            {done ? (
              <DialogButton title="Done" onPress={() => capture.set(null)} />
            ) : (
              <DialogButton title="Open next report" disabled={!!busy} onPress={() => void post()} />
            )}
          </>
        ) : done ? (
          <>
            <Text style={ink}>Feedback posted</Text>
            {results.map(
              (r, i) =>
                !r.browser && (
                  <View key={r.url}>
                    <DialogButton title={drafts[i].title} variant="soft" onPress={() => void Linking.openURL(r.url)} />
                    {!!r.warning && <Text style={muted}>{redact(r.warning)}</Text>}
                  </View>
                ),
            )}
            <DialogButton title="Done" onPress={() => capture.set(null)} />
          </>
        ) : (
          <>
            <Text style={muted}>syncra-studio / brigadier · Public</Text>
            {drafts.map((d, i) => (
              <View key={i} style={{ gap: space(2) }}>
                <Text accessibilityRole="header" style={ink}>
                  {d.title}
                </Text>
                {!!d.duplicate && <Text style={muted}>Comment on issue #{d.duplicate}</Text>}
                <Text selectable style={ink}>
                  {d.body}
                </Text>
              </View>
            ))}
            {png && shot && included.includes("Screenshot") ? (
              <Image
                accessibilityLabel="Annotated screenshot"
                source={{ uri: "data:image/png;base64," + png }}
                style={{ width: "100%", aspectRatio: shot.width / shot.height }}
              />
            ) : null}
            {publicSections(evidence, included).map(({ name, text }) => (
              <View key={name}>
                <Text style={muted}>{name}</Text>
                <Text selectable style={ink}>
                  {text}
                </Text>
              </View>
            ))}
            <Text style={ink}>Include in public issue</Text>
            {evidenceNames
              .filter((k) => k !== "Error shown" || evidence[k])
              .map((k) => (
                <View key={k} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 44 }}>
                  <Text style={ink}>{k}</Text>
                  <Switch
                    label={k}
                    on={included.includes(k)}
                    disabled={!!busy || !!results.length || (k === "Screenshot" ? !png : !evidence[k])}
                    onChange={(on) => include((old) => (on ? [...old, k] : old.filter((n) => n !== k)))}
                  />
                </View>
              ))}
            {browserAttachment && included.includes("Screenshot") && <Text style={muted}>{browserNotice(drafts)}</Text>}
            {!!attachmentWarning && (
              <Text accessibilityRole="alert" style={muted}>
                {attachmentWarning}
              </Text>
            )}
            {!!results.length && (
              <Text style={muted}>
                {results.length} of {drafts.length} posted.
              </Text>
            )}
            <DialogButton
              title={drafts.length > 1 ? "Post public reports" : "Post public issue"}
              disabled={!!busy || !!attachmentWarning}
              onPress={() => void post()}
            />
            <DialogButton
              title="Edit report"
              variant="soft"
              disabled={!!busy || !!results.length}
              onPress={() => {
                setImageReady(false);
                setDrafts([]);
                fail("");
              }}
            />
          </>
        )}
        {busy ? <Text style={muted}>{busy}</Text> : !ready ? <Text style={muted}>Loading diagnostics…</Text> : null}
        {code && (
          <>
            <Text selectable style={ink}>
              {code.code}
            </Text>
            <CopyButton text={code.code} copied="Code copied" size="code" />
            <DialogButton title="Open GitHub" onPress={() => void Linking.openURL(code.url)} />
            <DialogButton title="Cancel sign-in" variant="soft" onPress={() => void run(["feedback", "sign-in", "cancel"]).catch((e) => fail(String(e)))} />
          </>
        )}
        {!!error && (
          <Text accessibilityRole="alert" style={{ color: color.destructive }}>
            {error}
          </Text>
        )}
      </View>
    </Sheet>
  );
}
