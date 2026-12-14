// One item's row by its kind, after the desktop's components/thread/body.tsx and thread/rows.tsx; with the group
// line and a skill's steps, which draw rows in turn.
import { useSyncExternalStore } from "react";
import { View } from "react-native";
import { liveLine } from "../../../../app/shared/session/turn";
import { lists, thread } from "../../mac/mac";
import type { Item, StepKind, Turn } from "../../../../app/shared/thread";
import { type Group, running, type StepLine } from "../../../../app/shared/lines";
import { ApprovalRow, QuestionRow } from "./asks";
import { FileChangeItem } from "./file-change";
import { AssistantMessage, PeerBubble, ThinkingLine, ThoughtRow, UserBubble } from "./message";
import { ForkedLine, ImageRow, MockupRow, OvernightRow, PeerRow, StartedLine } from "./moments";
import { ChangeLine, Compaction, NoticeItem, SwitchRow } from "./notices";
import { groupWords, ORDER, toolFix, UNKNOWN_STEP } from "../../../../app/shared/words";
import { Globe, Info, Lightbulb, Mcp } from "../../../../app/ui/src/icons";
import { Box, Capped, Line, Opening, s, StepIcon, Toggle, useKept, Words } from "./parts";
import { SubagentRow, TeamRow } from "./team";
import { ShellRow, ToolFixLine, ToolRow } from "./tool";

/**
 * One item's row. `step` marks one of an opened group's steps, a command saying its line alone [D95]; `actions`
 * false keeps a final answer's marks off it, for the marks line under it to draw.
 */
export function Body({ item, turn, step, actions = true, batch, under }: { item: Item; turn: Turn | undefined; step: boolean; actions?: boolean; batch?: Extract<Item, { kind: "childAgent" }>[]; /** The user's message with another right under it [D193]. */ under?: boolean }) {
  switch (item.kind) {
    case "group":
      return null;
    case "message":
      if (item.origin === "peer" && item.from) return <PeerBubble item={item} />;
      if (item.role === "user") return <UserBubble item={item} under={under} />;
      return <AssistantMessage item={item} final={actions && item.final === true} />;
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
      return <QuestionRow item={item} turn={turn} />;
    case "childAgent":
      return <SubagentRow items={batch ?? [item]} />;
    case "compaction":
      // Without a reported progress it draws as done (D71).
      return <Compaction progress={item.progress} />;
    case "notice":
      return <NoticeItem item={item} />;
    case "line":
      return <ChangeLine item={item} />;
    case "switch":
      return <SwitchRow item={item} />;
    case "team":
    case "team_step":
    case "team_still":
      return <TeamRow item={item} />;
    case "mockup":
      return <MockupRow item={item} />;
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
      return <ImageRow item={item} />;
    case "browser_handoff": {
      const state = item.status === "waiting" ? "waiting" : item.status === "handed_back" ? "handed back" : item.status === "closed" ? "tab closed" : "ended";
      const label = [item.site, item.reason].filter(Boolean).join(" · ") || "Browser handoff";
      return (
        <Line>
          <StepIcon icon={Globe} />
          <Words verb={label} object={`· ${state}`} live={item.status === "waiting"} />
        </Line>
      );
    }
    default:
      // `unknown`, and any kind newer than this app: the event as it came.
      return <UnknownRow keep={item.id} raw={"raw" in item ? item.raw : item} />;
  }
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
 * The group line for every run of steps [D697]. Once steps finish, its summary line stays visible (and
 * expandable) while the live step, thought, or working word draws under it [D755, D762].
 */
export function GroupLine({ item, turn, open, steps, live, members, onToggle }: { item: Group; turn: Turn | undefined; open: boolean; steps: Pick<StepLine, "id" | "item" | "turn" | "step">[]; live?: Item; members: readonly Item[]; onToggle: (id: string) => void }) {
  // Thinking only while Rust says the agent works, never under an open question [D170].
  const thinks = liveLine(useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === thread.get()?.id)?.state)) === "thinking";
  const going = (turn?.status === "running" || turn?.held === true) && thinks;
  const now = live?.kind === "reasoning" ? thinks && <ThinkingLine heading={live.heading} turn={turn?.id} /> : live ? <Body item={live} turn={turn} step={false} /> : item.run && going ? <ThinkingLine turn={turn?.id} /> : null;
  const ended = members.filter((member) => !running(member) && !(member.kind === "reasoning" && member.streaming));
  const summary = ended.length > 0 && (!now || ended.some((member) => member.kind !== "reasoning"));
  if (!now && !summary) return null;
  const words = groupWords(ended);
  const kinds = ended.map((m): StepKind | null => (m.kind === "fileChange" ? "edit" : m.kind === "childAgent" ? "agent" : m.kind === "tool" ? (m.step ?? "other") : null));
  const kind = ORDER.find((k) => kinds.includes(k));
  const mcp = kind === "other" && ended.every((m) => m.kind !== "tool" || Boolean(m.server));
  return (
    <View>
      {summary && (
        <Toggle open={open} label={words} onPress={() => onToggle(item.id)}>
          {/* Only MCP tools: the MCP glyph, as their own rows [D666]; only thoughts, the thought's. */}
          <StepIcon kind={kind} icon={!kind ? Lightbulb : mcp ? Mcp : undefined} />
          <Words verb={words} />
        </Toggle>
      )}
      {open && steps.length > 0 && (
        <View style={s.steps}>
          {steps.map((step) => (
            <Body key={step.id} item={step.item} turn={step.turn} step={step.step} />
          ))}
        </View>
      )}
      {now && (summary ? <View style={{ paddingTop: 12 }}>{now}</View> : now)}
    </View>
  );
}

type Tool = Extract<Item, { kind: "tool" }>;

/** A tool item's row, its skill's own steps under it. */
export function ToolItem({ item, turn, bare }: { item: Tool; turn: Turn | undefined; bare: boolean }) {
  const command = item.command ?? item.input;
  const fix = item.progress === "running" ? null : toolFix(command, item.output);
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
      steps={item.log?.length ? <SkillSteps id={item.id} log={item.log} counts={item.logSteps ?? []} turn={turn} /> : undefined}
      description={item.description}
    />
  );
  return fix ? <View>{row}<ToolFixLine fix={fix} command={command} /></View> : row;
}

/** A skill's own steps under its row as one group: "Ran 16 commands", its running step in its place [D227]. */
function SkillSteps({ id, log, counts, turn }: { id: string; log: Item[]; counts: Group["steps"]; turn: Turn | undefined }) {
  const key = `${id}:steps`;
  const [open, setOpen] = useKept(key);
  const group: Group = { id: key, turnId: turn?.id ?? "", kind: "group", steps: counts, span: [0, 0] };
  const ended = log.filter((step) => !running(step)).map((step) => ({ id: step.id, item: step, turn, step: true }));
  return <GroupLine item={group} turn={turn} open={open} steps={ended} live={log.findLast(running)} members={log} onToggle={() => setOpen(!open)} />;
}
