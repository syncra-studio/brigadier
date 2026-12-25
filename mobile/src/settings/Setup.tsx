// An install, update or sign-in running on the Mac, under its agent or account, as the desktop's SetupLine and SetupCode
// (accounts/parts.tsx, onboarding/agents.tsx): what it does; a sign-in's one-time code and its page where the agent
// gives one, to finish on any device; else its code page and a field for the code it shows; else, as it runs in a
// terminal or browser on the Mac, "Finish on your Mac". Cancel, Try again, and a code sent, each signed.
import { useState } from "react";
import { Alert, Linking, Text, View } from "react-native";
import { type Agent, type Run, runFailure, setupWords } from "../../../app/shared/accounts";
import { CopyButton, DialogButton } from "../Button";
import { Input } from "../kit";
import { color, mono, radius, space, text } from "../theme";
import { ErrorLine } from "../thread/rows/parts";
import { st, type useChanges } from "./parts";

/** A run's size on the Mac: one line wide enough that its page's address isn't broken, as the desktop's. */
export const SIZE = ["--cols", "500", "--rows", "10"];

export const setupArgs = (agent: string, action: Run["action"], account?: string) => ["setup", agent, action, ...(account ? ["--account", account] : []), ...SIZE];
const closeArgs = (agent: string, account?: string) => ["setup", agent, "close", ...(account ? ["--account", account] : []), "--cancel"];

export function SetupBlock({ agent, run, account, changes, onRetry, onChanged }: { agent: Agent; run: Run | null | undefined; account?: string; changes: ReturnType<typeof useChanges>; onRetry?: () => void; onChanged: () => void }) {
  const [code, setCode] = useState("");
  const key = `setup:${account ?? agent.name}`;
  const busy = Boolean(changes.busy[key]);
  const problem = runFailure(run, agent.label);
  if (!run || (!run.running && !problem)) return <ErrorLine error={changes.failed[key]} xs />;
  const signIn = run.action === "sign-in";
  const cancel = () =>
    changes.ask(key, { title: `Stop this on your computer?`, body: `${agent.label}'s ${signIn ? "sign-in" : run.action} on your computer stops.`, shown: setupWords(run, agent.label), args: closeArgs(agent.name, account) }, (reply) => (typeof reply.note === "string" && Alert.alert(reply.note), onChanged()));
  const send = () =>
    changes.ask(key, { title: `Send this code to your computer?`, body: `It is typed into ${agent.label}'s sign-in there.`, shown: code.trim(), args: ["setup", agent.name, "code", code.trim(), ...(account ? ["--account", account] : [])] }, () => (setCode(""), onChanged()));
  const page = run.code_page;
  return (
    <View style={{ gap: space(2) }}>
      <Text style={[st.rowLine, problem ? { color: color.destructive } : null]}>
        {problem ?? (signIn && !page ? `Finish signing in to ${agent.label} on your computer: its sign-in is open there.` : signIn && !run.device_code ? `Finish signing in to ${agent.label}: open its code page, then paste the code it shows.` : setupWords(run, agent.label))}
      </Text>
      {run.running && signIn && run.device_code && page ? (
        <View style={box.code}>
          <Text selectable style={box.digits}>{run.device_code}</Text>
          <CopyButton text={run.device_code} copied="Code copied" size="code" />
        </View>
      ) : null}
      {run.running && signIn && page ? (
        <View style={{ alignSelf: "flex-start" }}>
          <DialogButton title={run.device_code ? "Enter it on the code page" : "Open the code page"} variant="soft" size="sm" onPress={() => void Linking.openURL(page)} />
        </View>
      ) : null}
      {run.running && signIn && page && !run.device_code ? (
        <View style={{ flexDirection: "row", gap: space(2), alignItems: "center" }}>
          <Input label="The code from the code page" placeholder="Paste the code" value={code} onChange={setCode} autoCapitalize="none" autoCorrect={false} style={{ flex: 1 }} />
          <DialogButton title="Send" size="sm" busy={busy} disabled={!code.trim() || code.trim().startsWith("--")} onPress={send} />
        </View>
      ) : null}
      <View style={{ flexDirection: "row", gap: space(2) }}>
        {run.running ? <DialogButton title="Cancel" variant="soft" size="sm" busy={busy} onPress={cancel} /> : null}
        {problem && onRetry ? <DialogButton title="Try again" variant="soft" size="sm" onPress={onRetry} /> : null}
      </View>
      <ErrorLine error={changes.failed[key]} xs />
    </View>
  );
}

const box = {
  code: { flexDirection: "row", alignItems: "center", gap: space(2), alignSelf: "flex-start", paddingHorizontal: space(3), paddingVertical: space(1.5), borderRadius: radius.sm, backgroundColor: color.fillSubtle },
  digits: { ...text.base, fontFamily: mono, color: color.foreground, letterSpacing: 2 },
} as const;
