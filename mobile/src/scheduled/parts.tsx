// What Scheduled's pages share: how a schedule or a run stands as one mark, a line of an option that opens a picker, a red line with its way on.
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { End, State } from "../../../app/shared/scheduled";
import { CheckCircle, ChevronDown, HandRaised, PauseCircle } from "../../../app/ui/src/icons";
import { SidebarError, SidebarSpinner } from "../../../app/ui/src/icons/sidebar";
import { Clock } from "../../../app/ui/src/icons/source";
import { pick } from "../ask";
import { DialogButton } from "../Button";
import { Spin } from "../compose/motion";
import { ListRow } from "../sheets/group";
import { color } from "../theme";

/** The desktop's marks (scheduled/state.tsx), a clock for one that waits for its time. */
export function Mark({ kind }: { kind: State["kind"] | End }) {
  if (kind === "working") return <Spin><SidebarSpinner className="size-icon-md text-foreground" /></Spin>;
  if (kind === "needs") return <HandRaised className="size-icon-md text-group-yellow" />;
  // Turned over, its ring's i reads as an exclamation.
  if (kind === "failed") return <View style={{ transform: [{ rotate: "180deg" }] }}><SidebarError className="size-icon-md text-destructive" /></View>;
  if (kind === "done") return <CheckCircle className="size-icon-md text-group-green" />;
  if (kind === "paused" || kind === "stopped") return <PauseCircle className="size-icon-md text-muted-foreground" />;
  return <Clock className="size-icon-md text-muted-foreground" />;
}

/** An option's row: what it is, and what's picked at its end; a tap picks another from the list. */
export function Choice({ label, line, value, options, disabled, onChange }: { label: string; line?: string | false; value: string; options: readonly { value: string; label: string; line?: string }[]; disabled?: boolean; onChange: (value: string) => void }) {
  const at = options.findIndex((each) => each.value === value);
  const choose = async () => {
    const next = await pick({ title: label, options: options.map((each) => each.label), lines: options.map((each) => each.line), selected: at });
    if (next !== null && next !== at && options[next]) onChange(options[next].value);
  };
  return <PickRow label={label} line={line} shown={options[at]?.label ?? value} disabled={disabled} onPress={() => void choose()} />;
}

export const PickRow = ({ label, line, shown, disabled, onPress }: { label: string; line?: string | false; shown: string; disabled?: boolean; onPress: () => void }) => (
  <ListRow
    title={label}
    line={line || undefined}
    label={`${label}: ${shown}`}
    disabled={disabled}
    onPress={onPress}
    end={
      <View style={s.end}>
        <Text style={s.shown} numberOfLines={1}>{shown}</Text>
        <ChevronDown width={14} height={14} color={color.mutedForeground} />
      </View>
    }
  />
);

export const Failed = ({ error, action, onAction }: { error: string; action: string; onAction: () => void }) => (
  <View style={s.failed}>
    <Text accessibilityRole="alert" style={s.error}>{error}</Text>
    <DialogButton title={action} variant="link-blue" size="inline" onPress={onAction} />
  </View>
);

/** A row with its own button beside it, each its own to VoiceOver. */
export const Beside = ({ children, end }: { children: ReactNode; end: ReactNode }) => (
  <View style={s.beside}>
    <View style={{ flex: 1 }}>{children}</View>
    {end ? <View style={{ paddingRight: 16 }}>{end}</View> : null}
  </View>
);

const s = StyleSheet.create({
  end: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "60%" },
  shown: { flexShrink: 1, fontSize: 15, color: color.mutedForeground },
  failed: { gap: 6, alignItems: "flex-start", paddingHorizontal: 4 },
  error: { fontSize: 15, color: color.destructive },
  beside: { flexDirection: "row", alignItems: "center" },
});
