// The desktop's Feedback flow, sent by the paired computer with its own GitHub sign-in.
import { useSyncExternalStore } from "react";
import { Linking, Text, View } from "react-native";
import type { Frame } from "../../../app/shared/client";
import { store } from "../../../app/shared/store";
import { signed } from "../act/act";
import { CopyButton, DialogButton } from "../Button";
import { haptic } from "../haptics";
import { forMac } from "../compose/state";
import { Input } from "../kit";
import { linkOf, macNow } from "../link";
import { refusal } from "../powers/powers";
import { Sheet } from "../sheets/Sheet";
import { color, space } from "../theme";

type Report = Record<string, unknown>;
type Result = {title: string; outcome: string; reason?: string; url?: string; report?: Report};
type State = {open: boolean; mac: string; text: string; busy: boolean; step: string; error?: string; code?: string; url?: string; results?: Result[]};
const state = store<State>({open: false, mac: "", text: "", busy: false, step: ""});
const put = (value: Partial<State>) => state.set({...state.get(), ...value});
export const openFeedback = () => put({open: true, ...(state.get().busy ? {} : {mac: macNow()})});

async function send() {
  const start = state.get();
  if (start.busy || !start.text.trim()) return;
  const {run} = forMac(start.mac);
  const act = async (args: string[], ms?: number) => {
    if (macNow() !== start.mac) throw new Error("Return to this computer to finish sending.");
    const reply = await signed(args, ms);
    if (!reply.ok) throw new Error(refusal(reply));
    return reply;
  };
  put({busy: true, error: undefined, step: "Checking GitHub…"});
  try {
    const account = await run(["feedback", "account"]);
    if (!account.ok) throw new Error(refusal(account));
    if (!account.signed_in) {
      const signing = await act(["feedback", "sign-in"]);
      if (signing.state === "no-gh") throw new Error("Install the GitHub CLI on this computer, then try again.");
      if (signing.state === "code") {
        put({step: "Enter this code on GitHub, then return here.", code: signing.code, url: signing.url});
        // The computer allows fifteen minutes for GitHub sign-in.
        const done = await new Promise<Frame>((resolve) => linkOf(start.mac).request({op: "run", args: ["feedback", "sign-in", "wait"]}, resolve, 16 * 60_000));
        if (!done.ok) throw new Error(refusal(done));
      }
    }
    put({code: undefined, url: undefined, step: "Writing up your feedback and checking for repeats…"});
    const failed = start.results?.filter((r) => r.outcome === "failed");
    let reports = failed?.map((r) => r.report!);
    if (!reports?.length) {
      const written = await act(["feedback", "write", start.text], 16 * 60_000);
      if (written.opened) { put({results: [{...written.opened, outcome: "opened"}], step: "Ready to post on GitHub"}); return; }
      reports = written.reports;
    }
    put({step: "Sending to GitHub…"});
    // Filing may retry once without a label: two sixty-second attempts per report.
    const reply = await act(["feedback", "file", JSON.stringify(reports)], (2 * reports!.length + 1) * 60_000);
    const fresh = (reply.results as Result[]).map((r, i) => ({...r, report: reports![i]}));
    let at = 0;
    const results = failed?.length ? start.results!.map((r) => r.outcome === "failed" ? fresh[at++]! : r) : fresh;
    (results.some((r) => r.outcome === "failed") ? haptic.warning : haptic.success)();
    put({results, step: results.some((r) => r.outcome === "failed") ? "Some feedback couldn't be sent" : "Thanks, it’s sent"});
  } catch (e) { haptic.error(); put({error: e instanceof Error ? e.message : String(e)}); }
  finally { put({busy: false}); }
}

export function Feedback() {
  const now = useSyncExternalStore(state.subscribe, state.get);
  if (!now.open) return null;
  return <Sheet title="Send feedback" description="Say what’s wrong or what you’d like. Brigadier writes it up for its developers." onClose={() => {
    put({open: false});
    if (now.code) { void forMac(now.mac).run(["feedback", "sign-in", "cancel"]); }
  }}>
    <View style={{gap: space(3)}}>
      <Input label="Feedback" placeholder="What’s wrong, or what would you like? Several things at once is fine." multiline editable={!now.busy} value={now.text} onChange={(text) => put({text, results: undefined})} />
      {now.step ? <Text style={{color: color.mutedForeground}}>{now.step}</Text> : null}
      {now.error ? <Text accessibilityRole="alert" style={{color: color.destructive}}>{now.error}</Text> : null}
      {now.code ? <><Text selectable style={{color: color.foreground}}>{now.code}</Text><CopyButton text={now.code} copied="Code copied" size="code" /><DialogButton title="Open GitHub" onPress={() => void Linking.openURL(now.url!)} /></> : null}
      {now.results?.map((r, at) => <View key={at}><Text style={{color: color.foreground}}>{r.title}</Text>{r.reason ? <Text style={{color: color.destructive}}>{r.reason}</Text> : null}{r.url ? <DialogButton title={r.outcome === "opened" ? "Post on GitHub" : "Open report"} variant="soft" onPress={() => void Linking.openURL(r.url!)} /> : null}</View>)}
      <DialogButton title={now.results?.some((r) => r.outcome === "failed") || now.error ? "Try again" : "Send"} busy={now.busy} disabled={now.busy || !now.text.trim() || !!now.results?.every((r) => r.outcome !== "failed")} onPress={() => void send()} />
      <DialogButton title="Write it on GitHub yourself" variant="soft" onPress={() => void Linking.openURL("https://github.com/syncra-studio/brigadier/issues/new")} />
    </View>
  </Sheet>;
}
