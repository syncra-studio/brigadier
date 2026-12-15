// Mobile Morning Summary, Comparison, and sealed Overnight receipt blocks matching desktop parity.
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  INVARIANT_LABEL,
  type MorningRun,
  type OvernightReceipt,
  RECEIPT_WORDS,
  VERDICT_LABEL,
  reviewTallyText,
} from "../../../app/shared/overnight";
import { failure } from "../../../app/shared/session/run";
import { morningOutcome } from "../../../app/shared/thread";
import { duration, hhmm } from "../../../app/shared/words";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { Skeleton } from "../Loader";
import { color, fontWeight, radius, space, text } from "../theme";
import { type Picture, ThreadImage } from "../thread/Image";
import { ErrorLine } from "../thread/rows/parts";
import { sheet } from "./open";
import { Sheet, st as sheetSt } from "./Sheet";

function verdictColors(verdict: OvernightReceipt["verdict"]) {
  if (verdict === "ready") return { bg: color.successWash, fg: color.success };
  if (verdict === "fine") return { bg: color.warningWash, fg: color.warning };
  return { bg: color.destructiveWash, fg: color.destructive };
}

export function VerdictPill({ receipt }: { receipt: OvernightReceipt }) {
  const tone = verdictColors(receipt.verdict);
  return (
    <View style={[s.pill, { backgroundColor: tone.bg }]}>
      <Text style={[text.xs, { fontWeight: fontWeight.medium, color: tone.fg }]}>{VERDICT_LABEL[receipt.verdict]}</Text>
    </View>
  );
}

/** Sealed receipt details: hero screenshot, blockers, Try first, Must not break, and review tally. */
export function ReceiptPanel({ owner, receipt }: { owner: string; receipt: OvernightReceipt }) {
  const shots = receipt.viewport_shots?.length
    ? receipt.viewport_shots
    : receipt.hero
      ? [receipt.hero]
      : [];
  const hero = receipt.hero ?? shots[0];
  const pictures: Picture[] = shots.map((each) => ({
    owner,
    attachment: each.attachment,
    label: `${each.viewport} (${each.width}×${each.height})`,
  }));
  const inv = receipt.invariant;
  const invColor =
    inv.status === "passed"
      ? color.success
      : inv.status === "missing"
        ? color.mutedForeground
        : color.destructive;

  return (
    <View style={s.panel}>
      {hero && (
        <View style={s.heroWrap}>
          <ThreadImage
            owner={owner}
            attachment={hero.attachment}
            label={`${hero.viewport} screenshot`}
            set={pictures}
            style={s.heroImg}
          />
          {receipt.audit && (
            <Text style={[text.xs, { color: color.mutedForeground }]}>
              {RECEIPT_WORDS.auditCounts(receipt.audit.broken, receipt.audit.weak, receipt.audit.viewports.length)}
              {!receipt.audit.fresh ? " · Stale" : ""}
            </Text>
          )}
        </View>
      )}

      {receipt.blockers.length > 0 && (
        <View style={s.blockers}>
          <Text style={[text.xs, { fontWeight: fontWeight.medium, color: color.destructive }]}>{RECEIPT_WORDS.blockers}</Text>
          {receipt.blockers.map((each, i) => (
            <Text key={i} style={[text.xs, { color: color.foreground }]}>• {each}</Text>
          ))}
        </View>
      )}

      {receipt.warnings.length > 0 && (
        <View style={s.warnings}>
          <Text style={[text.xs, { fontWeight: fontWeight.medium, color: color.warning }]}>{RECEIPT_WORDS.warnings}</Text>
          {receipt.warnings.map((each, i) => (
            <Text key={i} style={[text.xs, { color: color.mutedForeground }]}>· {each}</Text>
          ))}
        </View>
      )}

      {receipt.try_first.length > 0 && (
        <View style={s.box}>
          <Text style={[text.xs, { fontWeight: fontWeight.medium, color: color.foreground }]}>{RECEIPT_WORDS.tryFirst}</Text>
          {receipt.try_first.map((step, i) => (
            <Text key={i} style={[text.xs, { color: color.mutedForeground }]}>{i + 1}. {step}</Text>
          ))}
        </View>
      )}

      <View style={s.box}>
        <View style={s.rowBetween}>
          <Text style={[text.xs, { fontWeight: fontWeight.medium, color: color.foreground }]}>{RECEIPT_WORDS.mustNotBreak}</Text>
          <Text style={[text.xs, { fontWeight: fontWeight.medium, color: invColor }]}>{INVARIANT_LABEL[inv.status]}</Text>
        </View>
        {inv.statement ? <Text style={[text.xs, { color: color.timelineTitle }]}>{inv.statement}</Text> : null}
        {inv.reason && inv.status !== "passed" ? <Text style={[text.xs, { color: color.destructive }]}>{inv.reason}</Text> : null}
      </View>

      <View style={s.box}>
        <View style={s.rowBetween}>
          <Text style={[text.xs, { fontWeight: fontWeight.medium, color: color.foreground }]}>{RECEIPT_WORDS.review}</Text>
          <Text style={[text.xs, { color: color.mutedForeground }]}>{reviewTallyText(receipt.review)}</Text>
        </View>
      </View>
    </View>
  );
}

/** Multi-run Morning Summary & Comparison sheet over a session thread. */
export function MorningSummary({
  id,
  onOpen,
  onClose,
}: {
  id: string;
  onOpen: (sessionId: string, title: string) => void;
  onClose: () => void;
}) {
  const { run } = forMac();
  const [runs, setRuns] = useState<MorningRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [compare, setCompare] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);

  useEffect(() => {
    let live = true;
    setError(null);
    void run(["overnight", "summary"]).then((reply) => {
      if (!live) return;
      if (!reply.ok) return setError(failure(reply));
      const list = (reply.runs as MorningRun[] | undefined) ?? [];
      setRuns(list);
      setPicked(list.slice(0, 2).map((r) => r.id));
    });
    return () => {
      live = false;
    };
  }, [id]);

  const toggle = (runId: string) =>
    setPicked((prev) => (prev.includes(runId) ? prev.filter((x) => x !== runId) : [...prev.slice(-1), runId]));

  const shown = compare && runs ? runs.filter((r) => picked.includes(r.id)) : runs ?? [];

  return (
    <Sheet title={RECEIPT_WORDS.title} onClose={onClose}>
      <ErrorLine error={error} />
      {runs && runs.length > 1 && (
        <View style={s.tabs}>
          <DialogButton title={RECEIPT_WORDS.summaryTab} size="sm" variant={!compare ? "default" : "soft"} onPress={() => setCompare(false)} />
          <DialogButton title={`${RECEIPT_WORDS.compareTab} (${picked.length})`} size="sm" variant={compare ? "default" : "soft"} onPress={() => setCompare(true)} />
        </View>
      )}
      {compare && runs && (
        <View style={s.chips}>
          {runs.map((each) => {
            const on = picked.includes(each.id);
            return (
              <Pressable key={each.id} onPress={() => toggle(each.id)} style={[s.chip, on && s.chipOn]}>
                <Text style={[text.xs, { color: on ? color.foreground : color.mutedForeground }]} numberOfLines={1}>{each.title}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
      {!runs && !error && <Skeleton words="Loading morning summary…" />}
      {runs && runs.length === 0 && <Text style={sheetSt.muted}>{RECEIPT_WORDS.noRunsDetail}</Text>}
      {shown.map((each) => (
        <View key={each.id} style={s.card}>
          <View style={s.rowBetween}>
            <Text style={[text.sm, { fontWeight: fontWeight.medium, color: color.foreground, flex: 1 }]} numberOfLines={1}>{each.title}</Text>
            <VerdictPill receipt={each.receipt} />
          </View>
          <Text style={[text.xs, { color: color.mutedForeground }]}>
            {[each.project?.name, each.branch, `${hhmm(each.at)} · ${duration(each.ms)}`].filter(Boolean).join(" · ")}
          </Text>
          {each.summary ? <Text style={[text.label, { color: color.timelineTitle }]}>{morningOutcome(each.summary)}</Text> : null}
          <ReceiptPanel owner={each.id} receipt={each.receipt} />
          <View style={s.tabs}>
            <DialogButton title={RECEIPT_WORDS.openChat} size="sm" onPress={() => (onClose(), onOpen(each.id, each.title))} />
            <DialogButton
              title={RECEIPT_WORDS.reviewChanges}
              size="sm"
              variant="soft"
              onPress={() => sheet.set({ id: each.id, kind: "changes", scope: `night:${each.since}-${each.at}` })}
            />
          </View>
        </View>
      ))}
    </Sheet>
  );
}

const s = StyleSheet.create({
  panel: { gap: space(2.5), paddingHorizontal: space(4), paddingTop: space(2) },
  heroWrap: { gap: space(1) },
  heroImg: { width: "100%", aspectRatio: 16 / 10, borderRadius: radius.row, backgroundColor: color.surfaceUnder },
  pill: { paddingHorizontal: space(2), paddingVertical: space(0.5), borderRadius: radius.capsule },
  blockers: { gap: space(1), padding: space(3), borderRadius: radius.row, backgroundColor: color.destructiveWash, borderWidth: 1, borderColor: color.destructiveBorder },
  warnings: { gap: space(1), padding: space(2.5), borderRadius: radius.row, backgroundColor: color.warningWash },
  box: { gap: space(1), padding: space(3), borderRadius: radius.row, backgroundColor: color.fillSubtle, borderWidth: 1, borderColor: color.divider },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(2) },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: space(2), marginBottom: space(2) },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space(1.5), marginBottom: space(3) },
  chip: { paddingHorizontal: space(2.5), paddingVertical: space(1), borderRadius: radius.capsule, backgroundColor: color.fillSubtle, borderWidth: 1, borderColor: color.divider },
  chipOn: { backgroundColor: color.fillHover, borderColor: color.input },
  card: { gap: space(2), padding: space(3.5), marginBottom: space(3), borderRadius: radius.overlay, backgroundColor: color.card, borderWidth: 1, borderColor: color.divider },
});
