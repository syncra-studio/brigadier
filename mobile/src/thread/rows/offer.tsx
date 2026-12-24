// Setup and suggestion cards in the thread, after the desktop's offer/card.tsx, with the phone's own controls. What only
// the computer can do says so.
import { Linking, StyleSheet, Text, View } from "react-native";
import type { ReactNode } from "react";
import type { Frame } from "../../../../app/shared/client";
import type { Offer, OfferAct, OfferStep } from "../../../../app/shared/offer";
import { isCard, listsSteps, OFFER_WORDS as W, offerLine, pastWords, stepsAhead, useOffer, useOfferFields, useOfferStates } from "../../../../app/shared/offer-state";
import { failure } from "../../../../app/shared/session/run";
import type { Item } from "../../../../app/shared/thread";
import { Check, Spinner, X } from "../../../../app/ui/src/icons";
import { signed } from "../../act/act";
import { confirm } from "../../ask";
import { CopyButton, DialogButton } from "../../Button";
import { Spin } from "../../compose/motion";
import { Card } from "../../kit";
import { StateDot } from "../../StateDot";
import { color, fontWeight, mono, radius, space } from "../../theme";
import { useThreadSession } from "../session-context";
import { Fields } from "./offer-fields";
import { OfferMark } from "./offer-look";
import { ErrorLine, Glyph, Live, RowIcon } from "./parts";
import { RaiseAction } from "./raise";

/** A refusal's words; a lost answer may still have reached the computer. */
export const words = (reply: Frame) =>
  reply.error === "closed" || reply.error === "timeout" ? "This may not have reached your computer. Check that it's on." : reply.error === "Not from the phone" ? "Nothing is waiting for this answer" : failure(reply);

type Send = (act: OfferAct, fields?: Record<string, string>) => void;
type Pressed = { offer: Offer; busy: OfferAct | null; error: string | null; send: Send };

/** The cards put up one after another, in one box as Settings' rows; once all are settled, plain lines. */
export function OfferRow({ items }: { items: Extract<Item, { kind: "offer" }>[] }) {
  const { id } = useThreadSession();
  const boxed = useOfferStates(id, items.map((item) => item.offer)).some(isCard);
  const rows = items.map((item) => <OfferCard key={item.id} offer={item.offer} boxed={boxed} />);
  return boxed ? <Card>{rows}</Card> : <View style={s.settled}>{rows}</View>;
}

function OfferCard({ offer, boxed }: { offer: Offer; boxed: boolean }) {
  const { id, mac } = useThreadSession();
  const { state, busy, error, send } = useOffer(id, offer, (args) => signed(args, undefined, mac), words);
  const pressed: Pressed = { offer, busy, error, send: (act, fields) => void send(act, fields) };
  if (!isCard(state)) return <View style={boxed && s.pastRow}><Past {...pressed} words={pastWords(offer, state)} /></View>;
  if (state === "open") return <OpenForm {...pressed} session={id} />;
  const steps = listsSteps(offer);
  const failed = state === "failed";
  // The step that failed says why itself.
  const why = failed && !(steps && offer.steps.some((step) => step.state === "failed" && step.detail)) ? (offer.steps.find((step) => step.state === "failed")?.detail ?? offer.error) : null;
  return (
    <Layout
      offer={offer}
      error={error ?? why}
      line={!steps && !failed && offer.steps[0] ? <StepNow step={offer.steps[0]} title={offer.title} /> : null}
      buttons={
        failed ? (
          <>
            <NotNow {...pressed} />
            <DialogButton title={W.retry} size="sm" disabled={busy !== null} busy={busy === "retry"} onPress={() => pressed.send("retry")} />
          </>
        ) : (
          <DialogButton title={W.cancel} variant="ghost" size="sm" disabled={busy !== null} busy={busy === "cancel"} onPress={() => pressed.send("cancel")} />
        )
      }
    >
      {steps ? <Steps steps={offer.steps} /> : null}
    </Layout>
  );
}

/** Settled: one quiet line, with the way back while Rust has one. */
function Past({ offer, words, busy, error, send }: Pressed & { words: string }) {
  // No tooltip here: what stays is said before it goes.
  const undo = async () => (!offer.keeps || (await confirm({ title: `${offer.undo}?`, body: offer.keeps, confirm: offer.undo! }))) && send("undo");
  const done = offer.state === "done";
  return (
    <View style={s.past}>
      <View style={s.line}>
        <OfferMark offer={offer} small />
        <Text style={[s.quiet, s.shrink]} numberOfLines={2}>{offer.title} · {words}</Text>
        {done && offer.undo ? <DialogButton title={offer.undo} variant="link-blue" size="inline" busy={busy !== null} onPress={() => void undo()} /> : null}
      </View>
      {done && offer.next ? <View style={s.under}><RaiseAction to={{ feature: offer.next.feature }} label={offer.next.label} /></View> : null}
      <ErrorLine error={error} xs />
    </View>
  );
}

/** As Settings' rows: its tile, its title over one line, what's to fill in or its steps, its buttons at the foot. */
function Layout({ offer, line, error, note, buttons, children }: { offer: Offer; line?: ReactNode; error?: string | null; note?: ReactNode; buttons: ReactNode; children?: ReactNode }) {
  const says = offerLine(offer);
  return (
    <View style={s.card}>
      <View style={s.head}>
        <OfferMark offer={offer} />
        <View style={s.words}>
          <Text style={s.title}>{offer.title}</Text>
          {line || (says ? <Text style={s.why}>{says}</Text> : null)}
        </View>
      </View>
      {children}
      {error ? <ErrorLine error={error} xs /> : note ? <Text style={s.hint}>{note}</Text> : null}
      <View style={s.foot}>{buttons}</View>
    </View>
  );
}

const NotNow = ({ busy, send }: Pressed) => <DialogButton title={W.notNow} variant="ghost" size="sm" disabled={busy !== null} onPress={() => send("decline")} />;

/** Its details and the accept. Its secrets go with it once it's accepted. */
function OpenForm({ session, ...pressed }: Pressed & { session: string }) {
  const { offer, busy, error, send } = pressed;
  const of = useOfferFields(session, offer);
  const asks = offer.fields.length > 0;
  return (
    <Layout
      offer={offer}
      error={error ?? offer.error}
      note={offer.terms ? <Terms words={offer.terms} /> : asks ? offer.why && offer.explain : stepsAhead(offer)}
      buttons={
        <>
          <NotNow {...pressed} />
          <DialogButton title={offer.accept} size="sm" disabled={busy !== null || of.missing} busy={busy === "accept"} onPress={() => send("accept", of.all())} />
        </>
      }
    >
      {asks ? <Fields of={of} locked={busy !== null} /> : null}
    </Layout>
  );
}

/** What accepting agrees to, its page a link. */
const Terms = ({ words }: { words: string }) =>
  words.split(/(https:\/\/\S+)/).map((part) => (part.startsWith("https://") ? <Text key={part} accessibilityRole="link" style={{ color: color.link }} onPress={() => void Linking.openURL(part)}>{part}</Text> : part));

/** A card's only step, in place of its line: what it is at, never the title again. */
function StepNow({ step, title }: { step: OfferStep; title: string }) {
  if (step.state !== "running") return <Step step={step.label === title ? { ...step, label: W.waiting } : step} />;
  if (step.progress != null) return <Step step={step} />;
  return <Live>{step.detail || (step.label === title ? W.working : step.label)}</Live>;
}

function Steps({ steps }: { steps: OfferStep[] }) {
  if (!steps.length) return null;
  return (
    <View style={s.steps}>
      {steps.map((step) => (
        <View key={step.id} style={s.step}>
          <Glyph><Mark state={step.state} /></Glyph>
          <View style={s.words}><Step step={step} /></View>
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

const s = StyleSheet.create({
  card: { paddingHorizontal: space(4), paddingVertical: space(3.5), gap: space(3) },
  head: { flexDirection: "row", gap: space(3) },
  words: { flex: 1, minWidth: 0, gap: space(0.5) },
  fill: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  title: { fontSize: 16, lineHeight: 21, fontWeight: fontWeight.medium, color: color.foreground },
  why: { fontSize: 14, lineHeight: 19, color: color.mutedForeground },
  hint: { fontSize: 13, lineHeight: 18, color: color.quietForeground },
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
  settled: { gap: space(2) },
  pastRow: { paddingHorizontal: space(4), paddingVertical: space(3) },
  past: { gap: space(1) },
  under: { paddingLeft: 20 + space(2) },
  line: { flexDirection: "row", alignItems: "center", gap: space(2) },
  quiet: { fontSize: 13, lineHeight: 18, color: color.mutedForeground },
});
