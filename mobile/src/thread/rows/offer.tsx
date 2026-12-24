// A setup or suggestion card in the thread, after the desktop's offer/card.tsx, with the phone's own controls. What only
// the computer can do says so.
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import type { Frame } from "../../../../app/shared/client";
import type { OfferField, OfferStep } from "../../../../app/shared/offer";
import { isCard, OFFER_WORDS as W, pastWords, useOffer, type OfferFields, useOfferFields } from "../../../../app/shared/offer-state";
import { DAYS } from "../../../../app/shared/scheduled";
import { failure } from "../../../../app/shared/session/run";
import type { Item } from "../../../../app/shared/thread";
import { Check, ChevronDown, Spinner, X } from "../../../../app/ui/src/icons";
import { offerIcon } from "../../../../app/ui/src/icons/offer";
import { signed } from "../../act/act";
import { confirm, pick } from "../../ask";
import { CopyButton, DialogButton } from "../../Button";
import { Spin } from "../../compose/motion";
import { haptic } from "../../haptics";
import { Input } from "../../kit";
import { StateDot } from "../../StateDot";
import { color, fontWeight, mono, radius, space, text, touch } from "../../theme";
import { useThreadSession } from "../session-context";
import { ErrorLine, Glyph, Live, RowIcon } from "./parts";

/** A refusal's words; a lost answer may still have reached the computer. */
export const words = (reply: Frame) =>
  reply.error === "closed" || reply.error === "timeout" ? "This may not have reached your computer. Check that it's on." : reply.error === "Not from the phone" ? "Nothing is waiting for this answer" : failure(reply);

export function OfferRow({ item: { offer } }: { item: Extract<Item, { kind: "offer" }> }) {
  const { id, mac } = useThreadSession();
  const { state, busy, error, send } = useOffer(id, offer, (args) => signed(args, undefined, mac), words);
  const Icon = offerIcon(offer.feature);
  if (!isCard(state)) {
    // No tooltip here: what stays is said before it goes.
    const undo = async () => (!offer.keeps || (await confirm({ title: `${offer.undo}?`, body: offer.keeps, confirm: offer.undo! }))) && send("undo");
    return (
      <View style={s.past}>
        <View style={s.line}>
          <RowIcon icon={Icon} size={13} />
          <Text style={[s.quiet, s.shrink]} numberOfLines={2}>{offer.title} · {pastWords(offer, state)}</Text>
          {state === "done" && offer.undo ? <DialogButton title={offer.undo} variant="link-blue" size="inline" busy={busy !== null} onPress={() => void undo()} /> : null}
        </View>
        <ErrorLine error={error} xs />
      </View>
    );
  }
  const locked = busy !== null;
  const notNow = <DialogButton title={W.notNow} variant="ghost" size="sm" disabled={locked} onPress={() => void send("decline")} />;
  // The step that failed says why itself.
  const why = state === "failed" && offer.steps.some((step) => step.state === "failed" && step.detail) ? null : offer.error;
  return (
    <View style={s.card}>
      <View style={s.head}>
        <View style={s.tile}><RowIcon icon={Icon} tint={color.foreground} /></View>
        <View style={s.fill}>
          <Text style={s.title}>{offer.title}</Text>
          <Text style={s.why}>{offer.why}</Text>
        </View>
      </View>
      {state === "open" ? (
        <OpenForm offer={offer} session={id} locked={locked} busy={busy === "accept"} error={error ?? why} notNow={notNow} onAccept={(fields) => void send("accept", fields)} />
      ) : (
        <>
          <Steps steps={offer.steps} />
          <ErrorLine error={error ?? why} xs />
          <View style={s.foot}>
            {state === "failed" ? (
              <>
                {notNow}
                <DialogButton title={W.retry} size="sm" disabled={locked} busy={busy === "retry"} onPress={() => void send("retry")} />
              </>
            ) : (
              <DialogButton title={W.cancel} variant="ghost" size="sm" disabled={locked} busy={busy === "cancel"} onPress={() => void send("cancel")} />
            )}
          </View>
        </>
      )}
    </View>
  );
}

/** Its details and the accept. Its secrets go with it once it's accepted. */
function OpenForm({ offer, session, locked, busy, error, notNow, onAccept }: { offer: Extract<Item, { kind: "offer" }>["offer"]; session: string; locked: boolean; busy: boolean; error?: string | null; notNow: React.ReactNode; onAccept: (fields: Record<string, string>) => void }) {
  const of = useOfferFields(session, offer);
  return (
    <>
      {offer.fields.map((field) => <Field key={field.key} field={field} of={of} locked={locked} />)}
      <Steps steps={offer.steps} />
      {error ? <ErrorLine error={error} xs /> : offer.explain ? <Text style={s.hint}>{offer.explain}</Text> : null}
      <View style={s.foot}>
        {notNow}
        <DialogButton title={offer.accept} size="sm" disabled={locked || of.missing} busy={busy} onPress={() => onAccept(of.all())} />
      </View>
    </>
  );
}

const HALF_HOURS = Array.from({ length: 48 }, (_, at) => `${String(Math.floor(at / 2)).padStart(2, "0")}:${at % 2 ? "30" : "00"}`);

function Field({ field, of, locked }: { field: OfferField; of: OfferFields; locked: boolean }) {
  return (
    <View style={s.field}>
      <Text style={s.label}>{field.label}</Text>
      <Control field={field} value={of.value(field)} onChange={(next) => of.set(field, next)} locked={locked} />
      {field.hint ? <Text style={s.hint}>{field.hint}</Text> : null}
    </View>
  );
}

function Control({ field, value, onChange, locked }: { field: OfferField; value: string; onChange: (next: string) => void; locked: boolean }) {
  if (field.type === "days") {
    const on = value.split(",").filter(Boolean);
    return (
      <View style={s.days} accessibilityRole="toolbar" accessibilityLabel={field.label}>
        {DAYS.map((each) => {
          const day = String(each.day);
          const picked = on.includes(day);
          return (
            <Pressable
              key={day}
              accessibilityRole="button"
              accessibilityLabel={each.name}
              accessibilityState={{ selected: picked, disabled: locked }}
              disabled={locked}
              hitSlop={{ top: (touch - DAY) / 2, bottom: (touch - DAY) / 2 }}
              onPress={() => (haptic.select(), onChange((picked ? on.filter((one) => one !== day) : [...on, day]).sort().join(",")))}
              style={[s.day, picked && { backgroundColor: color.fillActive }]}
            >
              <Text style={[s.dayText, picked && { color: color.foreground }]}>{each.letter}</Text>
            </Pressable>
          );
        })}
      </View>
    );
  }
  if (field.type === "choice" || field.type === "time") {
    // A time between the half hours stays in the list it's picked from.
    const options = field.type === "choice" ? (field.options ?? []) : [...new Set([...HALF_HOURS, value].filter(Boolean))].sort().map((time) => ({ value: time, label: time }));
    const at = options.findIndex((each) => each.value === value);
    const choose = () => void pick({ title: field.label, options: options.map((each) => each.label), selected: at }).then((next) => next !== null && onChange(options[next]!.value));
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={`${field.label}, ${options[at]?.label ?? "not set"}`} disabled={locked} onPress={() => (haptic.light(), choose())} style={({ pressed }) => [s.select, pressed && { backgroundColor: color.fillHover }]}>
        <Text style={[s.value, s.shrink]} numberOfLines={1}>{options[at]?.label ?? ""}</Text>
        <RowIcon icon={ChevronDown} size={13} />
      </Pressable>
    );
  }
  const secret = field.type === "secret";
  return (
    <Input
      label={field.label}
      value={value}
      onChange={onChange}
      secure={secret}
      multiline={field.type === "long"}
      placeholder={field.optional ? W.optional : ""}
      editable={!locked}
      {...(secret && { autoCapitalize: "none" as const, autoCorrect: false, textContentType: "oneTimeCode" as const })}
    />
  );
}

function Steps({ steps }: { steps: OfferStep[] }) {
  if (!steps.length) return null;
  return (
    <View style={s.steps}>
      {steps.map((step) => (
        <View key={step.id} style={s.step}>
          <Glyph><Mark state={step.state} /></Glyph>
          <View style={s.fill}><Step step={step} /></View>
        </View>
      ))}
    </View>
  );
}

function Mark({ state }: { state: OfferStep["state"] }) {
  if (state === "running") return <Spin><RowIcon icon={Spinner} size={13} /></Spin>;
  if (state === "done") return <RowIcon icon={Check} size={13} tint={color.success} />;
  if (state === "failed") return <RowIcon icon={X} size={13} tint={color.destructive} />;
  return <StateDot tone={state === "waiting" ? "needs" : "off"} />;
}

function Step({ step }: { step: OfferStep }) {
  const share = step.state === "running" && step.progress != null ? Math.round(Math.min(1, Math.max(0, step.progress)) * 100) : null;
  const { open } = step;
  // A code can be typed on any device; a page without one, a system switch and the app's own dialogs are the computer's.
  const here = step.code && open?.kind === "url" && /^https:\/\//i.test(open.target) ? open : null;
  return (
    <>
      <View style={s.line}>
        <View style={s.fill}>
          {step.state === "running" ? <Live>{step.label}</Live> : <Text style={[s.stepText, (step.state === "waiting" || step.state === "failed") && { color: color.foreground }]}>{step.label}</Text>}
        </View>
        {share !== null ? <Text style={s.share}>{share}%</Text> : null}
      </View>
      {share !== null ? (
        <View style={s.track} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: share }}>
          <View style={[s.bar, { width: `${share}%` }]} />
        </View>
      ) : null}
      {step.state === "failed" ? <ErrorLine error={step.detail} xs /> : step.detail ? <Text style={s.hint}>{step.detail}</Text> : null}
      {step.state === "waiting" && (here || open) ? (
        here ? (
          <View style={s.act}>
            <View style={s.code}>
              <Text style={s.codeText} selectable>{step.code}</Text>
              <CopyButton text={step.code!} copied={W.copied} size="xs" />
            </View>
            <DialogButton title={here.label} size="sm" onPress={() => void Linking.openURL(here.target)} />
          </View>
        ) : (
          <Text style={s.hint}>{W.onComputer}</Text>
        )
      ) : null}
    </>
  );
}

const DAY = space(8);
const s = StyleSheet.create({
  card: { marginTop: space(3), padding: space(3.5), gap: space(3), borderRadius: radius.surface, backgroundColor: color.fillSubtle, borderWidth: 1, borderColor: color.border },
  head: { flexDirection: "row", gap: space(3) },
  tile: { width: space(8), height: space(8), borderRadius: radius.iconButton, backgroundColor: color.fill, alignItems: "center", justifyContent: "center" },
  fill: { flex: 1, minWidth: 0, gap: space(1) },
  shrink: { flexShrink: 1 },
  title: { fontSize: 15, lineHeight: 20, fontWeight: fontWeight.semibold, color: color.foreground },
  why: { fontSize: 15, lineHeight: 20, color: color.mutedForeground },
  hint: { fontSize: 13, lineHeight: 18, color: color.quietForeground },
  field: { gap: space(1.5) },
  label: { fontSize: 13, lineHeight: 18, color: color.mutedForeground },
  value: { fontSize: 15, lineHeight: 20, color: color.foreground },
  select: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: space(1.5), minHeight: touch, paddingHorizontal: space(3.5), borderRadius: radius.capsule, backgroundColor: color.fill },
  days: { flexDirection: "row", justifyContent: "space-between" },
  day: { width: DAY, height: DAY, borderRadius: radius.capsule, alignItems: "center", justifyContent: "center" },
  dayText: { fontSize: 15, color: color.faintForeground },
  foot: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: space(2) },
  steps: { gap: space(2.5) },
  step: { flexDirection: "row", gap: space(2) },
  stepText: { fontSize: 15, lineHeight: 20, color: color.mutedForeground },
  share: { fontFamily: mono, fontSize: 13, lineHeight: 20, color: color.mutedForeground },
  track: { height: 2, borderRadius: radius.capsule, backgroundColor: color.fillHover, overflow: "hidden" },
  bar: { height: 2, backgroundColor: color.progress },
  act: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(3), paddingTop: space(1) },
  code: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: space(9), paddingHorizontal: space(3), borderRadius: radius.capsule, backgroundColor: color.fill },
  codeText: { fontFamily: mono, fontSize: 15, color: color.foreground },
  past: { marginTop: space(2), gap: space(1) },
  line: { flexDirection: "row", alignItems: "center", gap: space(2) },
  quiet: { fontSize: 13, lineHeight: 18, color: color.mutedForeground },
});
