// A tool call and a `!` command, after the desktop's components/thread/tool.tsx and session/bang-row.tsx.
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { allowedBy, type PendingApproval } from "../../../../app/shared/cards";
import type { Item, Progress, StepKind } from "../../../../app/shared/thread";
import { actionWords, shellEnding, type ToolFix } from "../../../../app/shared/words";
import { toolFixTarget, toolRowWords } from "../../../../app/shared/thread-rows";
import type { ToolStep } from "../../../../app/shared/live-work";
import { readImage } from "../../../../app/shared/files";
import { InlineImage, ReplyImages } from "../../powers/View";
import { DialogButton } from "../../Button";
import { useThreadSession } from "../session-context";
import { forMac } from "../../compose/state";
import { settingsAsk } from "../../lists/Sessions";
import { sheet } from "../../sheets/open";
import { color, fontWeight, radius, space, text } from "../../theme";
import { Check, Mcp, Stop } from "../../../../app/ui/src/icons";
import { SURFACE_ICONS } from "./live";
import { RaiseAction } from "./raise";
import { useWash, type Wash, washEach, washed } from "../Find";
import { Box, Capped, ErrorLine, goesIn, Line, lineWash, Opening, RowIcon, s, StepIcon, useKept, Words } from "./parts";

/** Inside the step it allowed: "Allowed by you" or by Brigadier, and the agent's reason when it gave one [D173]. */
export function Allowed({ approval }: { approval: PendingApproval }) {
  return (
    <Text style={[s.row, st.allowed]} selectable>
      {allowedBy(approval)}{approval.reason ? <Text style={{ color: color.rowForeground }}> · {approval.reason}</Text> : null}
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
  uses,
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
  /** What on screen it uses: its line says what it did there. */
  uses?: ToolStep["uses"];
}) {
  const { command, skill, object, live, verb, what } = toolRowWords({ kind, name, input, progress, line, bare, server, description, uses });
  const label = what ? `${verb} ${what}` : verb;
  const wash = useWash(keep);
  // Its texts in Rust's order, the second what it opens to: a command's line after what its agent said it does, any other's
  // input after its name. Another tool's is its name alone, and a skill opens to no input.
  const texts = command ? [description ?? "", line || object, line && !line.includes(input) ? input : ""] : [name, input];
  const inside = kind === "other" || skill ? null : washEach(texts, wash)[1];
  const head = (open: boolean) => {
    const [onVerb, onWhat] = washEach([verb, what ?? ""], lineWash(wash, inside, open));
    return (
      <>
        <StepIcon kind={bare && command ? "run" : kind} icon={progress === "cancelled" ? Stop : uses ? SURFACE_ICONS[uses.surface] : server ? Mcp : undefined} />
        <Words verb={verb} object={what} live={progress === "running"} wash={what ? onWhat : onVerb} verbWash={onVerb} />
      </>
    );
  };
  // A running step opens only when it's a command: its output shows as it comes. A running skill's steps show under it.
  if (live && !command) {
    return (
      <View>
        <Line>{head(false)}</Line>
        {steps && <View style={st.under}>{steps}</View>}
      </View>
    );
  }
  if (skill && !steps && !output) return <Line>{head(false)}</Line>;
  return (
    <Opening
      keep={keep}
      label={label}
      wash={inside}
      detail={
        <>
          {approval && <Allowed approval={approval} />}
          {skill ? (
            <>
              {steps && <View style={st.under}>{steps}</View>}
              {output ? <Box title="Output"><Capped keep={`${keep}:out`} text={output} style={st.boxText} /></Box> : null}
            </>
          ) : command ? (
            <ShellBox keep={keep} wash={inside} command={line || object} output={output} progress={progress} exitCode={exitCode} />
          ) : (
            <ToolDetail keep={keep} wash={inside} image={readImage(kind, input)} name={server ? `${object}: ${actionWords(name)}` : name} what={server ? actionWords(name) : "Input"} input={input} output={output} failed={progress === "failed"} />
          )}
        </>
      }
    >
      {head}
    </Opening>
  );
}

/** A command's box: "Shell", the command (two lines until tapped), its newest output, how it ended. */
export function ShellBox({ keep, wash, command, output, progress, exitCode }: { keep: string; /** Find's, on the command. */ wash?: Wash | null; command: string; output: string; progress: Progress; exitCode: number | null }) {
  const [tapped, setWhole] = useKept(`${keep}:command`);
  const whole = tapped || goesIn(wash);
  const ending = shellEnding(progress, exitCode);
  return (
    <View style={st.shell}>
      <Text style={st.shellTitle}>Shell</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`$ ${command}`} accessibilityState={{ expanded: whole, disabled: whole }} disabled={whole} onPress={() => setWhole(true)} style={st.command}>
        <Text style={s.code} numberOfLines={whole ? undefined : 2} selectable={whole}>
          <Text style={{ color: color.mutedForeground }}>$ </Text>
          {washed(command, wash)}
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
function ToolDetail({ keep, wash, image, name, what, input, output, failed }: { keep: string; wash?: Wash | null; /** The image it read, drawn as its output, as the desktop's. */ image?: string; name: string; what: string; input: string; output: string; failed: boolean }) {
  if (image && !output && !failed) {
    return (
      <View style={st.toolDetail}>
        <Box title={what}><Capped keep={`${keep}:in`} text={input} wash={wash} style={st.boxText} /></Box>
        <ReplyImages keep={keep}><InlineImage src={image} alt="" fallback={null} /></ReplyImages>
      </View>
    );
  }
  return (
    <View style={st.toolDetail}>
      {failed && <ErrorLine error={`${name} failed.`} />}
      {input ? <Box title={what}><Capped keep={`${keep}:in`} text={input} wash={wash} style={st.boxText} /></Box> : null}
      {output ? <Box title="Output"><Capped keep={`${keep}:out`} text={output} style={st.boxText} /></Box> : !failed && <Text style={[text.sm, { color: color.mutedForeground }]}>Tool returned no content</Text>}
    </View>
  );
}

/**
 * A failed `brigadier skill run`, `mcp`, `sim` or `computer` under its row, as the desktop's session/tool-fix.tsx [D60]:
 * its plain line and one button. Accounts opens Providers and Install the agent's own page; for `sim` and `computer`,
 * Install and Turn on put up their setup card, or run it again once they're ready; Retry asks the agent to run it again.
 */
export function ToolFixLine({ fix, command }: { fix: ToolFix; command: string }) {
  const { id } = useThreadSession();
  const target = toolFixTarget(fix);
  const again = () => {
    const { run, sends } = forMac();
    if (id) void sends.sendMessage(run, id, `Run \`${command}\` again.`);
  };
  return (
    <View style={[s.wrap, st.under]}>
      <ErrorLine error={fix.line} />
      {target !== "retry" && "feature" in target ? (
        <RaiseAction to={target} label={fix.fix} onReady={again} />
      ) : (
        <DialogButton title={fix.fix} variant="link-blue" size="inline" onPress={target === "retry" ? again : () => settingsAsk.set({ at: target.agent ? { page: "agent", name: target.agent } : { page: "providers" } })} />
      )}
    </View>
  );
}

/** A `!` command the user ran [D316]: as a command's row; its output and Stop in a sheet, where the Mac has Open in terminal. */
export function ShellRow({ item }: { item: Extract<Item, { kind: "shell" }> }) {
  const { id } = useThreadSession();
  const output = () => {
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
