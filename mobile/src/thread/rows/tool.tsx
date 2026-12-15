// A tool call and a `!` command, after the desktop's components/thread/tool.tsx and session/bang-row.tsx.
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PendingApproval } from "../../../../app/shared/cards";
import type { Item, Progress, StepKind } from "../../../../app/shared/thread";
import { actionWords, shellEnding, toolObject, type ToolFix, VERBS } from "../../../../app/shared/words";
import { running } from "../../../../app/shared/lines";
import { readImage } from "../../../../app/shared/files";
import { InlineImage, ReplyImages } from "../../powers/View";
import { DialogButton } from "../../Button";
import { thread } from "../../mac/mac";
import { forMac } from "../../compose/state";
import { settingsAsk } from "../../lists/Sessions";
import { sheet } from "../../sheets/open";
import { color, fontWeight, radius, space, text } from "../../theme";
import { Check, Mcp, Stop } from "../../../../app/ui/src/icons";
import { Box, Capped, ErrorLine, Line, Opening, RowIcon, s, StepIcon, useKept, Words } from "./parts";

/** Inside the step it allowed: "Allowed by you", and the agent's reason when it gave one [D173]. */
export function Allowed({ approval }: { approval: PendingApproval }) {
  return (
    <Text style={[s.row, st.allowed]} selectable>
      Allowed by you{approval.reason ? <Text style={{ color: color.rowForeground }}> · {approval.reason}</Text> : null}
    </Text>
  );
}

/**
 * One tool call: "Ran pnpm test", "Reading blocks.ts", by its kind. A finished call opens: a command to its Shell box,
 * any other tool to its input and output. A failed tool reads "— failed"; a stopped one "Stopped …"; a queued one "Waiting to run …".
 */
export function ToolRow({
  keep,
  kind = "other",
  name,
  input,
  output,
  progress,
  exitCode,
  line,
  bare = false,
  server,
  approval,
  steps,
  description,
}: {
  keep: string;
  kind?: StepKind;
  name: string;
  input: string;
  output: string;
  progress: Progress;
  exitCode: number | null;
  line?: string | null;
  bare?: boolean;
  server?: string | null;
  approval?: PendingApproval;
  steps?: ReactNode;
  description?: string;
}) {
  const command = kind === "run" || Boolean(line);
  const skill = kind === "skill";
  const object = toolObject(kind, name, input, server);
  const said = command && description ? description : null;
  const shown = said ?? object;
  const colon = said ? ":" : "";
  const live = progress === "running" || progress === "pending";
  const [doing, done, waiting] = VERBS[kind] ?? VERBS.other; // A newer Mac's kind reads as any other tool.
  const [verb, what] =
    progress === "running" && server
      ? [`${object}:`, actionWords(name)]
      : progress === "pending"
        ? [`Waiting to ${waiting}${colon}`, shown]
        : progress === "cancelled"
          ? [`Stopped${colon}`, command ? shown : `${doing.toLowerCase()} ${object}`]
          : bare && command
            ? [line || object, null]
            : [`${live ? doing : done}${colon}`, progress === "failed" && !command ? `${object} — failed` : shown];
  const label = what ? `${verb} ${what}` : verb;
  const head = (
    <>
      <StepIcon kind={bare && command ? "run" : kind} icon={progress === "cancelled" ? Stop : server ? Mcp : undefined} />
      <Words verb={verb} object={what} live={progress === "running"} />
    </>
  );
  // A running step opens only when it's a command: its output shows as it comes. A running skill's steps show under it.
  if (live && !command) {
    return (
      <View>
        <Line>{head}</Line>
        {steps && <View style={st.under}>{steps}</View>}
      </View>
    );
  }
  if (skill && !steps && !output) return <Line>{head}</Line>;
  return (
    <Opening
      keep={keep}
      label={label}
      detail={
        <>
          {approval && <Allowed approval={approval} />}
          {skill ? (
            <>
              {steps && <View style={st.under}>{steps}</View>}
              {output ? <Box title="Output"><Capped keep={`${keep}:out`} text={output} style={st.boxText} /></Box> : null}
            </>
          ) : command ? (
            <ShellBox keep={keep} command={line || object} output={output} progress={progress} exitCode={exitCode} />
          ) : (
            <ToolDetail keep={keep} image={readImage(kind, input)} name={server ? `${object}: ${actionWords(name)}` : name} what={server ? actionWords(name) : "Input"} input={input} output={output} failed={progress === "failed"} />
          )}
        </>
      }
    >
      {head}
    </Opening>
  );
}

/** A command's box: "Shell", the command (two lines until tapped), its newest output, how it ended. */
export function ShellBox({ keep, command, output, progress, exitCode }: { keep: string; command: string; output: string; progress: Progress; exitCode: number | null }) {
  const [whole, setWhole] = useKept(`${keep}:command`);
  const ending = shellEnding(progress, exitCode);
  return (
    <View style={st.shell}>
      <Text style={st.shellTitle}>Shell</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`$ ${command}`} accessibilityState={{ expanded: whole, disabled: whole }} disabled={whole} onPress={() => setWhole(true)} style={st.command}>
        <Text style={s.code} numberOfLines={whole ? undefined : 2} selectable={whole}>
          <Text style={{ color: color.mutedForeground }}>$ </Text>
          {command}
        </Text>
      </Pressable>
      <View style={st.output}>
        {output ? <Capped keep={keep} text={output} tail style={st.outputText} /> : <Text style={[s.code, { color: color.mutedForeground }]}>No output</Text>}
      </View>
      {ending && (
        <View style={st.ending}>
          {ending === "Success" && <RowIcon icon={Check} size={13} />}
          <Text style={[s.small]}>{ending}</Text>
        </View>
      )}
    </View>
  );
}

/** `what`: its input's title, an MCP tool's own words ("search jira issues"). */
function ToolDetail({ keep, image, name, what, input, output, failed }: { keep: string; /** The image it read, drawn as its output, as the desktop's. */ image?: string; name: string; what: string; input: string; output: string; failed: boolean }) {
  if (image && !output && !failed) {
    return (
      <View style={st.toolDetail}>
        <Box title={what}><Capped keep={`${keep}:in`} text={input} style={st.boxText} /></Box>
        <ReplyImages keep={keep}><InlineImage src={image} alt="" fallback={null} /></ReplyImages>
      </View>
    );
  }
  return (
    <View style={st.toolDetail}>
      {failed && <ErrorLine error={`${name} failed.`} />}
      {input ? <Box title={what}><Capped keep={`${keep}:in`} text={input} style={st.boxText} /></Box> : null}
      {output ? <Box title="Output"><Capped keep={`${keep}:out`} text={output} style={st.boxText} /></Box> : !failed && <Text style={[text.sm, { color: color.mutedForeground }]}>Tool returned no content</Text>}
    </View>
  );
}

/**
 * A failed `brigadier skill run` or `brigadier mcp` under its row, as the desktop's session/tool-fix.tsx [D60]: its plain
 * line and one button. Accounts opens Providers, Install the agent's page, Retry asks the agent to run it again. An
 * extension's fix is on the Mac's Extensions page, which the phone has no page for, so its line stands alone.
 */
export function ToolFixLine({ fix, command }: { fix: ToolFix; command: string }) {
  const go = () => {
    const id = thread.get()?.id;
    if (fix.fix !== "Retry") return settingsAsk.set({ at: fix.fix === "Install" && fix.agent ? { page: "agent", name: fix.agent } : { page: "providers" } });
    const { run, sends } = forMac();
    if (id) void sends.sendMessage(run, id, `Run \`${command}\` again.`);
  };
  return (
    <View style={[s.wrap, st.under]}>
      <ErrorLine error={fix.line} />
      {fix.fix !== "Retry" && fix.extension ? null : <DialogButton title={fix.fix} variant="link-blue" size="inline" onPress={go} />}
    </View>
  );
}

/** A `!` command the user ran [D316]: as a command's row; its output and Stop in a sheet, where the Mac has Open in terminal. */
export function ShellRow({ item }: { item: Extract<Item, { kind: "shell" }> }) {
  const output = () => {
    const id = thread.get()?.id;
    if (id) sheet.set({ id, kind: "shell", cmd: item.cmd, command: item.command });
  };
  return (
    <View>
      <ToolRow keep={item.id} kind="run" name="" input={item.command} output={item.output} progress={item.progress} exitCode={item.exitCode} line={item.command} />
      {item.error ? <Text style={[text.sm, { color: color.destructive, paddingLeft: space(6) }]}>{item.error}</Text> : null}
      <View style={st.actions}>
        <DialogButton title={item.progress === "running" ? "Output · Stop" : "Output"} variant="ghost" size="sm" onPress={output} />
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  under: { gap: space(1), paddingVertical: space(1), paddingLeft: space(6) },
  allowed: { paddingTop: space(1), color: color.mutedForeground },
  // The desktop's ToolBox words.
  boxText: { color: color.actionHover },
  shell: { marginTop: space(1), overflow: "hidden", borderRadius: radius.shell, borderWidth: 1, borderColor: color.fillActive, backgroundColor: color.fill },
  shellTitle: { ...text.label, color: color.shellForeground, paddingHorizontal: space(2), paddingVertical: space(1) },
  command: { paddingHorizontal: space(2), paddingTop: space(2) },
  output: { padding: space(2) },
  outputText: { fontWeight: fontWeight.medium, color: color.shellForeground },
  ending: { flexDirection: "row", alignItems: "center", gap: space(1), alignSelf: "flex-end", paddingHorizontal: space(3), paddingVertical: space(1.5) },
  toolDetail: { gap: space(1), paddingTop: space(1) },
  actions: { flexDirection: "row", gap: space(1), paddingLeft: space(5) },
  // The desktop's ghost xs button.
});
