import { type ComponentType, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { haptic } from "../haptics";
import type { Frame } from "../../../app/shared/client";
import { type IconProps, ShieldExclamation, Trash } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { Card } from "../kit";
import { Sheet } from "../sheets/Sheet";
import { ErrorLine, s } from "../thread/rows/parts";
import { color } from "../theme";
import { macNow } from "../link";
import { signed } from "./act";

/** A row of what a confirm acts on or changes: its icon, what, and a grey line under. */
export type ConfirmRow = { Icon?: ComponentType<IconProps>; title: string; line?: string };

/**
 * The desktop's confirm dialog (components/confirm-dialog.tsx), only where the desktop asks too [phone-polish D21]: a
 * red bin (it deletes) or an amber shield (it turns something on) over the question, what it acts on and what changes
 * as rows, then one button; ✕ or a drag cancels [D144 D150]. Then signed with no prompt. `onDone` gets the Mac's
 * reply, or null when cancelled here. As tall as it holds.
 */
export function Confirm({ title, body, confirm = "Confirm", destructive, disabled, shown = "", rows = [], note, args = [], onConfirm, mac, onDone }: {
  title: string;
  body?: string;
  confirm?: string;
  /** Its action deletes or removes something: red. */
  destructive?: boolean;
  /** Its button greyed: it can't go yet, as `body` says. */
  disabled?: boolean;
  /** Shown whole and as is, the first row: the `!` line, the resolved path, or the answer. */
  shown?: string;
  /** What changes or stops, a row each, after `shown`. */
  rows?: readonly ConfirmRow[];
  /** Under the rows: how to switch it back. */
  note?: string;
  /** Several commands: signed in turn, stopping at the first that fails; `onDone` gets its reply and its index. */
  args?: string[] | string[][];
  /** Instead of `args`: the sheet closes at once and this goes on behind it, as the desktop's delete; `onDone` waits for its reply. */
  onConfirm?: () => Promise<Frame>;
  /** The Mac it was asked on: on any other, nothing is signed or sent. */
  mac?: string;
  onDone: (reply: Frame | null, at?: number) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ reply: Frame | Promise<Frame>; at: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Taps before the spinner shows don't start a second signature.
  const going = useRef(false);
  // Of several, how many went: a try again after a refusal goes on from there.
  const done = useRef(0);
  async function go() {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    setError(null);
    if (onConfirm) {
      const reply = onConfirm().catch((e): Frame => ({ ok: false, error: String(e) }));
      void reply.then((r) => (r.ok ? haptic.success : haptic.error)());
      return setResult({ reply, at: 0 });
    }
    const all = (typeof args[0] === "string" ? [args] : args) as string[][];
    let reply: Frame = { ok: true };
    for (; done.current < all.length; done.current++) {
      reply = mac !== undefined && macNow() !== mac ? { ok: false, error: "closed" } : await signed(all[done.current]!);
      if (!reply.ok) break;
    }
    if (all.length > 0) (reply.ok ? haptic.success : haptic.error)();
    // Nothing was sent: the sheet stays, so the user can try again or cancel.
    if (reply.error === "notSigned") {
      going.current = false;
      setBusy(false);
      return setError(String(reply.message));
    }
    // Keep the measured contents mounted until iOS finishes dismissing the sheet.
    setResult({ reply, at: Math.min(done.current, all.length - 1) });
  }
  // A switch's "<its label>: On" only says the title again; several lines are a command, kept in code.
  const repeats = !shown || shown.toLowerCase().startsWith(title.replace(/\?$/, "").toLowerCase());
  const code = shown.includes("\n");
  return (
    <Sheet
      fit
      title={title}
      description={body}
      hero={destructive ? { Icon: Trash, tone: color.destructive, tint: color.destructiveWashHover } : { Icon: ShieldExclamation, tone: color.warning, tint: color.warningWash }}
      shut={result !== null}
      onClose={() => result ? void Promise.resolve(result.reply).then((reply) => onDone(reply, result.at)) : !busy && onDone(null)}
      footer={<DialogButton title={confirm} variant={destructive ? "destructive" : "default"} size="lg" busy={busy} disabled={disabled} onPress={go} />}
    >
      {repeats && rows.length === 0 ? null : (
        <Card inset={52}>
          {repeats ? null : code ? <Text selectable style={[s.code, st.code]}>{shown}</Text> : <Row title={shown} />}
          {rows.map((row, at) => <Row key={at} {...row} />)}
        </Card>
      )}
      {note ? <Text style={st.note}>{note}</Text> : null}
      <ErrorLine error={error} xs />
    </Sheet>
  );
}

/** A row that wraps at any text size: its icon in a fixed slot, its words over a grey line. */
const Row = ({ Icon, title, line }: ConfirmRow) => (
  <View style={st.row}>
    <View style={st.icon}>{Icon ? <Icon width={18} height={18} color={color.mutedForeground} /> : null}</View>
    <View style={{ flex: 1, gap: 2 }}>
      <Text selectable style={st.title}>{title}</Text>
      {line ? <Text style={st.line}>{line}</Text> : null}
    </View>
  </View>
);

const st = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 12 },
  icon: { width: 24, minHeight: 22, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 17, color: color.foreground },
  line: { fontSize: 15, color: color.mutedForeground },
  code: { paddingHorizontal: 16, paddingVertical: 14 },
  note: { fontSize: 13, color: color.mutedForeground, textAlign: "center", paddingHorizontal: 16, marginTop: -4 },
});
