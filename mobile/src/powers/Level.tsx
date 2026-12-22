// The session's permission level, as the desktop's session/level.tsx and composer/pickers.tsx, a page of the composer's +
// sheet [D76]: its icon and label, orange on Full access; its list asking how the agent's actions should be approved, each level with
// its icon and line and a check on the one in use, Ask alone where the folder isn't trusted. Each change is signed with
// no prompt (power `level`); Full access asks first, in the desktop's confirm words.
import { useRef, useState } from "react";
import { StyleSheet, Text } from "react-native";
import { FULL_ACCESS_WORDS, LEVEL_MENU, LEVEL_WORDS, type LevelRow, type PermissionLevel as Level } from "../../../app/shared/session/composer";
import { modelScope } from "../../../app/shared/session/model";
import { trackLevel } from "../../../app/shared/session/start";
import { signed } from "../act/act";
import { Confirm } from "../act/Confirm";
import { Check, Code, Globe, HandRaised, ShieldExclamation, ShieldTerminal, Terminal } from "../../../app/ui/src/icons";
import { forMac, newId } from "../compose/state";
import { macNow } from "../link";
import { Card, ListRow } from "../sheets/group";
import { color } from "../theme";
import { refusal } from "./powers";

/** The desktop's Full access confirm words, what it reaches as rows [D144 D150]. */
export const FULL_ACCESS = {
  title: FULL_ACCESS_WORDS.title,
  body: FULL_ACCESS_WORDS.body,
  confirm: FULL_ACCESS_WORDS.confirm,
  rows: [
    { Icon: Code, title: "Change and delete files", line: "Anywhere in this project" },
    { Icon: Terminal, title: "Run any command", line: "Installs, builds, git, scripts" },
    { Icon: Globe, title: "Use the internet", line: "Open sites and download" },
  ],
  note: "Switch back any time from + › Permission.",
};

/** The desktop's levels (composer/pickers.tsx), each with its icon. */
const LEVEL_ICONS = { ask: HandRaised, auto: ShieldTerminal, full: ShieldExclamation };
const LEVELS = LEVEL_WORDS.map((each) => ({ ...each, Icon: LEVEL_ICONS[each.level] }));

/** A new chat's pick, kept on its page and sent with its start, nothing signed meanwhile [D50]. */
export type Chosen = { levels: readonly Level[]; level: Level; held: boolean; set: (level: Level) => void };
export type LevelState = ReturnType<typeof useLevel>;

/** The session's level, what can be picked and the pick, signed with no prompt; Full access asks first (`confirm`, drawn by its owner). */
export function useLevel(id: string, row: LevelRow | undefined, chosen?: Chosen) {
  const pk = macNow();
  const { models } = forMac(pk);
  const [pending, setPending] = useState<{ id: string; op: string; level: Level } | null>(null);
  const [asking, setAsking] = useState<{ op: string; level: Level; mac: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The newest pick's op: an older one's late reply is dropped.
  const latest = useRef<string | null>(null);
  if (pending && (pending.id !== id || row?.level_op === pending.op)) setPending(null);
  const levels = chosen?.levels ?? models.levelsOf(row?.levels ?? [], row?.picked?.backend ?? row?.backend, row?.picked?.model ?? row?.model, models.of(modelScope(id, row)));
  const held = chosen ? chosen.held : row?.held === true;
  const kept = held ? "ask" : (chosen?.level ?? pending?.level ?? row?.level ?? levels[0] ?? "ask");
  // Auto on a model without it runs as Ask.
  const value = kept === "auto" && levels.length > 0 && !levels.includes("auto") ? "ask" : kept;
  const shown = LEVELS.find((each) => each.level === value)!;
  const offered = LEVELS.filter((each) => levels.includes(each.level));
  const tone = value === "full" ? color.fullAccess : color.mutedForeground;
  /** Shows a pick at once; only the newest pick's refusal undoes it, with the Mac's words [D30, D40]. */
  const send = (asked: { op: string; level: Level; mac: string }) => {
    latest.current = asked.op;
    setPending({ ...asked, id });
    void trackLevel(id, () => signed(["level", id, asked.level, "--op", asked.op], undefined, asked.mac)).then((reply) => {
      if (reply.ok) return void setTimeout(() => setPending((now) => (now?.op === asked.op ? null : now)), 3000);
      if (latest.current !== asked.op) return;
      setPending(null);
      setError(refusal(reply));
    });
  };
  const pick = (level: Level) => {
    if (level === kept && !row?.level_refused) return;
    setError(null);
    const asked = { op: newId(), level, mac: pk };
    if (level === "full") setAsking(asked);
    else if (chosen) chosen.set(level);
    else send(asked);
  };
  const confirm = asking ? (
    <Confirm
      {...FULL_ACCESS}
      args={[]}
      mac={asking.mac}
      onDone={(reply) => {
        setAsking(null);
        // Confirmed: a new chat's pick is kept; a session's is shown at once and sent.
        if (reply?.ok) chosen ? chosen.set(asking.level) : send(asking);
      }}
    />
  ) : null;
  /** Its sheet closed: the Full access ask goes with it. */
  const cancel = () => setAsking(null);
  return { levels, held, value, shown, offered, tone, pick, confirm, cancel, error: error ?? row?.level_refused ?? null };
}

/** The levels as iOS's grouped list under the desktop's question, a check on the one in use; `onPick` after a pick. */
export function LevelList({ level, onPick }: { level: LevelState; onPick: () => void }) {
  return (
    <>
      <Text style={st.question}>{LEVEL_MENU.question}</Text>
      {level.held ? <Text style={st.untrusted}>{LEVEL_MENU.untrusted}</Text> : null}
      {level.error ? <Text style={st.error}>{level.error}</Text> : null}
      <Card>
        {level.offered.map((each) => {
          const on = each.level === level.value;
          const tone = each.level === "full" ? color.fullAccess : undefined;
          return (
            <ListRow
              key={each.level}
              icon={<each.Icon width={20} height={20} color={tone ?? color.mutedForeground} />}
              title={each.label}
              line={each.detail}
              tone={tone}
              label={`${each.label}${on ? ", chosen" : ""}`}
              disabled={level.held && each.level !== "ask"}
              end={on ? <Check width={17} height={17} color={color.link} /> : null}
              tap="select"
              onPress={() => (level.pick(each.level), onPick())}
            />
          );
        })}
      </Card>
    </>
  );
}


// iOS's grouped list under a 13 pt grey question: each level a finger tall or more, its line grey, a blue check at its end.
const st = StyleSheet.create({
  error: { fontSize: 13, color: color.destructive, paddingHorizontal: 16, paddingBottom: 8 },
  question: { fontSize: 13, color: color.mutedForeground, paddingHorizontal: 16, paddingBottom: 8 },
  untrusted: { fontSize: 13, color: color.mutedForeground, paddingHorizontal: 16, paddingBottom: 8 },
});
