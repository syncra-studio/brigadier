// The agent's plan, as the desktop's panel/plan.tsx opens it: the count, what's ended gathered in one row (shown
// whole once the plan is done, the newest ten with Show more), then what's left.
import { Spinning } from "../Loader";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { CheckCircle, ChevronDown, ChevronRight, Dot, PauseCircle, Warning, X } from "../../../app/ui/src/icons";
import { lists } from "../mac/mac";
import { color, fontWeight, space, touch } from "../theme";
import { Card } from "./group";
import { Line, Sheet, st } from "./Sheet";
import { PLAN_DONE, PLAN_TITLE, PLAN_ENDED as ENDED, PLAN_FINISHED as FINISHED, planCount, planEnded, planSaid } from "../../../app/shared/rows";

type Step = { text: string; status: string };
// The step in progress spins while the chat works, and is paused once it stops, as the desktop's.
const MARK: Record<string, (tone: string, working: boolean) => ReactNode> = {
  completed: (tone) => <CheckCircle width={20} height={20} color={tone} />,
  in_progress: (tone, working) => (working ? <Spinning size="small" color={tone} /> : <PauseCircle width={20} height={20} color={color.mutedForeground} />),
  cancelled: (tone) => <X width={20} height={20} color={tone} />,
  failed: () => <Warning width={20} height={20} color={color.warning} />,
};

/** A step whole, however long: its mark on the first line, its words wrapping under themselves. */
function StepRow({ step, working }: { step: Step; working: boolean }) {
  const tone = ENDED.has(step.status) ? color.mutedForeground : color.foreground;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, minHeight: touch, paddingHorizontal: 12, paddingVertical: 11 }} accessible accessibilityLabel={planSaid(step.status) + step.text}>
      <View style={{ minWidth: space(5), height: 22, alignItems: "center", justifyContent: "center" }}>{(MARK[step.status] ?? ((tone: string) => <Dot width={20} height={20} color={tone} />))(tone, working)}</View>
      <Text style={[st.lineText, { flex: 1, color: tone }, step.status === "in_progress" && { fontWeight: fontWeight.medium }]}>{step.text}</Text>
    </View>
  );
}

export function Plan({ id, onClose }: { id: string; onClose: () => void }) {
  const plan = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === id)?.plan) ?? [];
  const working = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === id)?.mark === "working");
  const [earlier, setEarlier] = useState(false);
  const [shown, setShown] = useState(FINISHED);
  const finished = plan.filter((step) => step.status === "completed");
  const failed = plan.filter((step) => step.status === "failed");
  // The cancelled and failed first, so the newest ten are the finished ones.
  const ended = [...plan.filter((step) => step.status === "cancelled"), ...failed, ...finished];
  const left = plan.filter((step) => !ENDED.has(step.status));
  const done = finished.length;
  const total = plan.filter((step) => step.status !== "cancelled").length;
  const over = plan.length > 0 && left.length === 0;
  return (
    <Sheet title={over ? PLAN_DONE : PLAN_TITLE} description={plan.length === 0 ? "The agent hasn't made a plan in this chat." : planCount(done, total, left.length, over)} onClose={onClose}>
      {plan.length > 0 && (
        <Card>
          {ended.length > 0 && !over && (
            <Line icon={<CheckCircle width={20} height={20} color={color.mutedForeground} />} end={earlier ? <ChevronDown width={13} height={13} color={color.mutedForeground} /> : <ChevronRight width={13} height={13} color={color.mutedForeground} />} onPress={() => setEarlier(!earlier)}>
              <Text style={[st.lineText, { color: color.mutedForeground }]}>{planEnded(done, ended.length, failed.length)}</Text>
            </Line>
          )}
          {(over || earlier) && ended.slice(-shown).map((step, at) => <StepRow key={`e:${step.status}:${step.text}:${at}`} step={step} working={working} />)}
          {(over || earlier) && ended.length > shown && (
            <Line onPress={() => setShown(shown + FINISHED)}>
              <Text style={[st.lineText, { color: color.mutedForeground }]}>Show {ended.length - shown} more</Text>
            </Line>
          )}
          {left.map((step, at) => <StepRow key={`l:${step.status}:${step.text}:${at}`} step={step} working={working} />)}
        </Card>
      )}
    </Sheet>
  );
}
