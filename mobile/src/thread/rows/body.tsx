// One item's row by its kind, after the desktop's components/thread/body.tsx and thread/rows.tsx; with the group
// line and a skill's steps, which draw rows in turn.
import { useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { liveLine, STILL_STARTING } from "../../../../app/shared/session/turn";
import { lists } from "../../mac/mac";
import type { Item, Turn } from "../../../../app/shared/thread";
import { type Group, type Picture, running, type StepLine } from "../../../../app/shared/lines";
import type { Used } from "../../../../app/shared/live-work";
import { useGroupRow, handoffStatusWords, toolFixTarget } from "../../../../app/shared/thread-rows";
import { DialogButton } from "../../Button";
import { Swap } from "../../lists/motion";
import { sheet } from "../../sheets/open";
import { StateDot } from "../../StateDot";
import { color, space } from "../../theme";
import { useThreadSession } from "../session-context";
import { ApprovalRow, QuestionRow } from "./asks";
import { BoardLineRow, BoardRow } from "./board";
import { FileChangeItem } from "./file-change";
import { AssistantMessage, PeerBubble, ThinkingLine, ThoughtRow, UserBubble, WorkingMark } from "./message";
import { ForkedLine, OvernightRow, PeerRow, Pictures, StartedLine } from "./moments";
import { ChangeLine, Compaction, NoticeItem, SwitchRow } from "./notices";
import { OLD_WIDGET, toolFix, UNKNOWN_STEP } from "../../../../app/shared/words";
import { Globe, Info, Lightbulb, Mcp } from "../../../../app/ui/src/icons";
import { Box, Capped, Line, Opening, s, StepIcon, Toggle, useKept, Words } from "./parts";
import { OfferRow } from "./offer";
import { LiveRow, SeenRow, SURFACE_ICONS } from "./live";
import { SubagentRow, TeamRow } from "./team";
import { ShellRow, ToolFixLine, ToolRow } from "./tool";

/**
 * One item's row. `step` marks one of an opened group's steps, a command saying its line alone [D95]; `actions`
 * false keeps a final answer's marks off it, for the marks line under it to draw.
 */
export function Body({ item, turn, step, actions = true, batch, results, pictures, used, under }: { item: Item; turn: Turn | undefined; step: boolean; actions?: boolean; batch?: Extract<Item, { kind: "childAgent" | "offer" }>[]; results?: Extract<Item, { kind: "team" }>[]; pictures?: Picture[]; /** What a turn's live row shows. */ used?: Used; /** The user's message with another right under it [D193]. */ under?: boolean }) {
  switch (item.kind) {
    case "group":
      return null;
    case "message":
      if (item.origin === "peer" && item.from) return <PeerBubble from={item.from} text={item.text} at={item.sentAt ?? 0} />;
      if (item.role === "user") return <UserBubble item={item} under={under || item.steer} />;
      return <AssistantMessage item={item} turn={turn} final={actions && item.final === true} />;
    case "a2ui":
      return item.text ? <AssistantMessage item={{ id: item.id, turnId: item.turnId, text: item.text }} final={false} /> : <Text style={s.row}>{OLD_WIDGET}</Text>;
    case "reasoning":
      // A thought is a line of the work; while it streams, the live line [D752].
      return item.streaming ? <ThinkingLine heading={item.heading} turn={turn?.id} /> : <ThoughtRow item={item} />;
    case "tool":
      return <ToolItem item={item} turn={turn} bare={step} />;
    case "fileChange":
      return <FileChangeItem item={item} />;
    case "approval":
      return <ApprovalRow item={item} turn={turn} />;
    case "question":
      return <QuestionRow item={item} />;
    case "childAgent":
      return <SubagentRow items={(batch as (typeof item)[] | undefined) ?? [item]} />;
    case "compaction":
      // Without a reported progress it draws as done (D71).
      return <Compaction id={item.turnId ? `${item.turnId}:${item.id}` : item.id} progress={item.progress} />;
    case "notice":
      return <NoticeItem item={item} />;
    case "line":
      return <ChangeLine item={item} />;
    case "switch":
      return <SwitchRow item={item} />;
    case "team":
    case "team_step":
    case "team_still":
      return <TeamRow item={item} results={results} />;
    case "board":
      return <BoardRow item={item} />;
    case "offer":
      return <OfferRow items={(batch as (typeof item)[] | undefined) ?? [item]} />;
    case "board_line":
      return <BoardLineRow item={item} />;
    case "overnight":
      return <OvernightRow item={item} />;
    case "peer":
      return <PeerRow item={item} />;
    case "shell":
      return <ShellRow item={item} />;
    case "started":
      return <StartedLine item={item} />;
    case "forked":
      return <ForkedLine item={item} />;
    case "image":
      return <Pictures pictures={pictures ?? [item]} />;
    case "live":
      return used ? <LiveRow item={item} used={used} turn={turn} /> : null;
    case "browser_handoff":
      return <HandoffRow item={item} />;
    default:
      // `unknown`, and any kind newer than this app: the event as it came.
      return <UnknownRow keep={item.id} raw={"raw" in item ? item.raw : item} />;
  }
}

type Handoff = Extract<Item, { kind: "browser_handoff" }>;
const TONE = { needs: color.warning, ready: color.success, off: color.quietForeground };

/**
 * An agent's browser tab handed to the user, as the desktop's HandoffRow: the site, why, and its state, with Open tab
 * while it waits; the user's note as they handed it back under it, on the rule under the globe.
 */
function HandoffRow({ item }: { item: Handoff }) {
  const { id, session } = useThreadSession();
  const { words, tone } = handoffStatusWords(item.status);
  const label = [item.site, item.reason].filter(Boolean).join(" · ") || "Browser handoff";
  const open = item.status === "waiting" && id && session?.tabs?.open.some((tab) => tab.id === item.tab);
  return (
    <View>
      <Line>
        <StepIcon icon={Globe} />
        <View style={[s.with, s.shrink]}>
          <Text style={[s.row, s.shrink]} numberOfLines={1}>{label}</Text>
          <View style={s.with}>
            <StateDot tone={tone} />
            <Text style={[s.row, { color: TONE[tone] }]}>{words}</Text>
          </View>
        </View>
        {open ? <DialogButton title="Open tab →" variant="link-blue" size="inline" onPress={() => sheet.set({ id, kind: "screen", tab: item.tab })} /> : null}
      </Line>
      {item.status === "handed_back" && item.note ? <Text style={[s.small, s.note]}>Note: “{item.note}”</Text> : null}
    </View>
  );
}

/** An event the app can't draw yet, as the desktop's UnknownRow: opening to the event as it came. */
function UnknownRow({ keep, raw }: { keep: string; raw: unknown }) {
  return (
    <Opening keep={keep} label={UNKNOWN_STEP} detail={<Box title="Event"><Capped keep={keep} text={JSON.stringify(raw, null, 2)} /></Box>}>
      <StepIcon icon={Info} />
      <Words verb={UNKNOWN_STEP} />
    </Opening>
  );
}

/**
 * The group line for every run of steps [D697]. One row that changes in place: the running step while they go,
 * what they did after [D755, D762].
 */
export function GroupLine({ item, turn, open, steps, live, members, onToggle }: { item: Group; turn: Turn | undefined; open: boolean; steps: Pick<StepLine, "id" | "item" | "turn" | "step" | "results">[]; live?: Item; members: readonly Item[]; onToggle: (id: string) => void }) {
  if (item.seen) return <SeenRow keep={item.id} members={members} />;
  return <StepsLine item={item} turn={turn} open={open} steps={steps} live={live} members={members} onToggle={onToggle} />;
}

function StepsLine({ item, turn, open, steps, live, members, onToggle }: Parameters<typeof GroupLine>[0]) {
  // Thinking only while Rust says the agent works, never under an open question [D170].
  const { id } = useThreadSession();
  const line = liveLine(useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === id)?.state));
  const meta = useGroupRow({ item, turn, live, members, open, line });
  if (!meta) return null;
  if (meta.wait && line === "starting") return <Text style={s.row}>{STILL_STARTING}</Text>;
  const { verb, what, kind, mcp, uses, mark, counts, live: moving } = meta;
  const icon = !kind ? Lightbulb : uses ? SURFACE_ICONS[uses] : mcp ? Mcp : undefined;
  // Opened, the running steps come last, whole: a skill's own steps, a command's output.
  const shown: typeof steps = open ? [...steps, ...members.filter(running).map((step) => ({ id: step.id, item: step, turn, step: false }))] : [];
  return (
    <View>
      <Toggle open={open} label={what ? `${verb} ${what}` : verb} empty={meta.wait} onPress={() => onToggle(item.id)}>
        {/* Only MCP tools: the MCP glyph, as their own rows [D666]; only thoughts, the thought's. */}
        <Swap name={mark ? "mark" : (uses ?? (mcp ? "mcp" : (kind ?? "thought")))} live={!!moving}>{mark ? <WorkingMark /> : <StepIcon kind={kind} icon={icon} />}</Swap>
        {/* A count going up changes in place. */}
        <Swap name={`${counts || !what ? verb : `${verb} ${what}`}${moving ? "…" : ""}`} live={!!moving} style={s.shrink}><Words verb={verb} object={what} live={moving} /></Swap>
      </Toggle>
      {shown.length > 0 && (
        <View style={s.steps}>
          {shown.map((step) => (
            <Body key={step.id} item={step.item} turn={step.turn} step={step.step} results={step.results} />
          ))}
        </View>
      )}
    </View>
  );
}

type Tool = Extract<Item, { kind: "tool" }>;

/** A tool item's row, its skill's own steps under it. */
export function ToolItem({ item, turn, bare }: { item: Tool; turn: Turn | undefined; bare: boolean }) {
  const command = item.command ?? item.input;
  const failed = item.progress === "running" ? null : toolFix(command, item.output);
  // On screen, what the agent gets past by itself stays a quiet line.
  const fix = failed && item.uses && toolFixTarget(failed) === "retry" ? null : failed;
  const row = (
    <ToolRow
      keep={item.id}
      kind={item.step}
      name={item.name}
      input={item.input}
      output={item.output}
      progress={item.progress}
      exitCode={item.exitCode}
      line={item.command}
      bare={bare}
      server={item.server}
      approval={item.approval}
      steps={item.log?.length ? <SkillSteps id={item.id} run={running(item)} log={item.log} counts={item.logSteps ?? []} turn={turn} /> : undefined}
      description={item.description}
      uses={item.uses}
    />
  );
  return fix ? <View>{row}<ToolFixLine fix={fix} command={command} /></View> : row;
}

/** A skill's own steps under its row as one group: "Ran 16 commands", its running step in its place [D227]. */
function SkillSteps({ id, run, log, counts, turn }: { id: string; run: boolean; log: Item[]; counts: Group["steps"]; turn: Turn | undefined }) {
  const key = `${id}:steps`;
  const [open, setOpen] = useKept(key);
  const group: Group = { id: key, turnId: turn?.id ?? "", kind: "group", steps: counts, span: [0, 0], run };
  const ended = log.filter((step) => !running(step)).map((step) => ({ id: step.id, item: step, turn, step: true }));
  return <GroupLine item={group} turn={turn} open={open} steps={ended} live={log.findLast(running)} members={log} onToggle={() => setOpen(!open)} />;
}
