// Two of the composer rail's items, after the desktop's: Live work (workers/strip.tsx) and the session's notices
// (session/notices.tsx, components/composer/rail.tsx's NoticeRow) [D104].
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { failure } from "../../../app/shared/session/run";
import type { SetupStep } from "../../../app/shared/thread";
import { onHand } from "../../../app/shared/workers";
import { ChevronRight, ExclamationMarkCircle, Info, Warning, X } from "../../../app/ui/src/icons";
import { TeamGlyph } from "../../../app/ui/src/icons/worker-glyphs";
import { thread } from "../mac/mac";
import { macNow, quiet, quietOn } from "../link";
import { store } from "../../../app/shared/store";
import { sheet } from "../sheets/open";
import { color, space, touch } from "../theme";
import { ErrorLine } from "../thread/rows/parts";
import { Link } from "./parts";
import type { Mac } from "../../modules/link";
import { type Status, useStanding } from "../macs/Macs";
import { actOn, type How } from "../workers/act";
import { useWorkers, waiting, type Worker, WorkerLine } from "../workers/Workers";

/** Session `id`'s workers at work or waiting, oldest first, as the strip lists them; none, no strip. */
export const useLiveWork = (id: string) => useWorkers(id).filter(onHand).reverse();

// shortcut: a copy of the desktop's stripWords (workers/strip.tsx); move it to app/shared/workers.ts with the next main merge.
/** "2 workers working · 1 waiting · 1 paused": the first count names them, zeros are left out. */
function stripWords(workers: readonly Worker[]): string {
  const held = workers.filter(waiting).length;
  const paused = workers.filter((worker) => worker.kind === "paused").length;
  const counts = [[workers.length - held - paused, "working"], [held, "waiting"], [paused, "paused"]] as const;
  return counts
    .filter(([count]) => count > 0)
    .map(([count, word], index) => (index === 0 ? `${count} ${count === 1 ? "worker" : "workers"} ${word}` : `${count} ${word}`))
    .join(" · ");
}

/**
 * Live work, as the desktop's strip: a lone worker is its own row, with Pause or Resume and End; more are counted on
 * one line. A tap opens the Workers sheet, the phone's Workers tab, with Pause all and End all.
 */
export function LiveWork({ id, workers }: { id: string; workers: readonly Worker[] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = () => sheet.set({ id, kind: "workers" });
  const act = (how: How, ids: readonly string[]) => {
    setBusy(true);
    setError(null);
    void actOn(id, how, ids).then((reply) => {
      setBusy(false);
      if (!reply.ok) setError(failure(reply));
    });
  };
  const lone = workers.length === 1 ? workers[0]! : null;
  return (
    <View accessibilityLabel="Live work">
      {lone ? (
        <WorkerLine compact worker={lone} busy={busy} onOpen={open} onAct={(how) => act(how, [lone.id])} />
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel={`${stripWords(workers)}, show them`} onPress={open} style={({ pressed }) => [st.workersRow, pressed && { opacity: 0.7 }]}>
          <TeamGlyph className="size-4" />
          <Text style={st.workersWords} numberOfLines={1}>{stripWords(workers)}</Text>
          <ChevronRight width={14} height={14} color={color.mutedForeground} />
        </Pressable>
      )}
      {error ? <View style={st.error}><ErrorLine error={error} /></View> : null}
    </View>
  );
}

const STEP: Record<SetupStep["kind"], string> = { worktree: "the worktree", build: "the build output", setupScript: "the setup script", background: "the background script", cli: "the agent's install" };
const ICONS = {
  info: <Info width={17} height={17} color={color.mutedForeground} />,
  warning: <Warning width={17} height={17} color={color.warning} />,
  error: <ExclamationMarkCircle width={17} height={17} color={color.destructive} />,
};
type Notice = { id: string; level: keyof typeof ICONS; text: string; retry?: () => void };

// Page `id`'s computer stopped trying (Can't reach…, doesn't know this iPhone…): its strip says so with Try again.
const down = store<{ id: string; words: string; retry: () => void } | null>(null);

/** Page `id`'s computer `pk` as its strip tells it: Reconnecting while it tries, then in place how it stands [D32]. */
export function useDown(id: string, pk: string, paired: { macs: Mac[]; status: Record<string, Status> }, onConnect: (mac: Mac) => void) {
  const line = useStanding();
  const s = paired.status[pk] ?? "cancelled";
  // A lost stream always tries again: still Reconnecting.
  const mac = s !== "connecting" && s !== "connected" && s !== "lost" ? paired.macs.find((each) => each.pk === pk) : undefined;
  const words = mac ? line(s, mac) : null;
  useEffect(() => (mac && words ? (down.set({ id, words, retry: () => onConnect(mac) }), () => down.set(null)) : undefined), [id, words, mac]);
}

/**
 * The session's notices the phone can tell, as the desktop's: its link to the computer coming back, and a setup that
 * didn't finish. The rest of the desktop's have their own place here (a load that failed, in the thread's place; a
 * retiring model, in the model pill). ✕ hides one for this view only.
 */
export function useNotices(id: string, connected: boolean): (Notice & { dismiss: () => void })[] {
  // Subscribe only to the failed setup step kind so streaming text deltas never re-render the notice strip.
  const failedKind = useSyncExternalStore(thread.subscribe, () => {
    const s = thread.get()?.id === id ? thread.get()?.session : null;
    return s?.setup?.steps.find((step) => step.state === "failed")?.kind ?? null;
  });
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const standing = useSyncExternalStore(down.subscribe, down.get);
  const hushed = useSyncExternalStore(quiet.subscribe, () => quietOn(macNow()));
  const notices: Notice[] = [];
  if (failedKind) notices.push({ id: "setup", level: "warning", text: `Setup didn’t finish: ${STEP[failedKind]} failed. Its step above says why.` });
  // Coming back quietly, it says nothing till the quiet time ends.
  if (!connected && (standing?.id === id || !hushed)) notices.push(standing?.id === id ? { id: "down", level: "info", text: standing.words, retry: standing.retry } : { id: "offline", level: "info", text: "Reconnecting to your computer…" });
  return notices.filter((notice) => !gone.has(notice.id)).map((notice) => ({ ...notice, dismiss: () => setGone(new Set(gone).add(notice.id)) }));
}

/** One notice, as the desktop's NoticeRow: its tinted icon, the words, ✕. */
export function NoticeRow({ notice }: { notice: Notice & { dismiss: () => void } }) {
  return (
    <View style={st.row} accessibilityRole={notice.level === "info" ? undefined : "alert"}>
      {ICONS[notice.level]}
      <Text style={[st.words, notice.level === "error" && { color: color.destructive }]} numberOfLines={1}>{notice.text}</Text>
      {notice.retry ? <Link title="Try again" onPress={notice.retry} /> : null}
      <Pressable accessibilityRole="button" accessibilityLabel="Dismiss notice" hitSlop={(touch - 16) / 2} onPress={notice.dismiss}>
        <X width={16} height={16} color={color.mutedForeground} />
      </Pressable>
    </View>
  );
}

// The strip's px-3.5 py-2 row, as Overnight's; iOS's 15 pt words.
const st = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(3.5), paddingVertical: space(2), minHeight: touch },
  words: { flex: 1, fontSize: 15, color: color.foreground },
  workersRow: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(3), paddingVertical: space(1.5), minHeight: 38 },
  workersWords: { flex: 1, fontSize: 14, color: color.foreground },
  error: { paddingHorizontal: space(3), paddingBottom: space(1.5) },
});
