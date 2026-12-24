// Setup and suggestion cards in the thread, after the desktop's offer/card.tsx, with the phone's own controls. What only
// the computer can do says so.
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import type { ReactNode } from "react";
import type { Frame } from "../../../../app/shared/client";
import type { Offer, OfferAct, OfferStep } from "../../../../app/shared/offer";
import { failedWords, isCard, listsSteps, OFFER_WORDS as W, offerLine, pastWords, stepAt, stepWords, termsLink, useOffer, useOfferFields, useOfferStates } from "../../../../app/shared/offer-state";
import { failure } from "../../../../app/shared/session/run";
import type { Item } from "../../../../app/shared/thread";
import { Check, ChevronDown, Spinner, X } from "../../../../app/ui/src/icons";
import { signed } from "../../act/act";
import { confirm } from "../../ask";
import { CopyButton, DialogButton } from "../../Button";
import { Spin } from "../../compose/motion";
import { haptic } from "../../haptics";
import { Card } from "../../kit";
import { StateDot } from "../../StateDot";
import { color, fontWeight, mono, radius, space, touch } from "../../theme";
import { useThreadSession } from "../session-context";
import { Fields } from "./offer-fields";
import { OfferMark } from "./offer-look";
import { ErrorLine, Glyph, Live, RowIcon, useKept } from "./parts";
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
  if (!isCard(state)) return <View style={boxed && [s.pastRow, state === "done" && offer.undo && s.undoes]}><Past {...pressed} words={pastWords(offer, state)} /></View>;
  return state === "open" ? <OpenForm {...pressed} session={id} /> : <Started {...pressed} />;
}

/** Settled: one quiet line, with the way back while Rust has one. */
function Past({ offer, words, busy, error, send }: Pressed & { words: string }) {
  // No tooltip here: what stays is said before it goes.
  const undo = async () => (!offer.keeps || (await confirm({ title: `${offer.undo}?`, body: offer.keeps, confirm: offer.undo! }))) && send("undo");
  const done = offer.state === "done";
  return (
    <View style={s.past}>
      <View style={s.pastLine}>
        <OfferMark offer={offer} small />
        {/* What came of it stays whole; the title gives way. */}
        <View style={s.settledWords}>
          <Text style={[s.why, s.shrink]} numberOfLines={1}>{offer.title}</Text>
          <Text style={[s.why, s.result]} numberOfLines={done ? 1 : 2}> · {words}</Text>
        </View>
        {done && offer.undo ? <DialogButton title={offer.undo} variant="quiet" size="inline" busy={busy !== null} onPress={() => void undo()} /> : null}
      </View>
      {done && offer.next ? <View style={s.under}><RaiseAction to={{ feature: offer.next.feature }} label={offer.next.label} /></View> : null}
      <ErrorLine error={error} xs />
    </View>
  );
}

type Slim = { offer: Offer; line?: string | null; live?: boolean; /** Words that can't be cut to one line. */ whole?: boolean; error?: string | null; terms?: string | null; opened: boolean; onOpened: (opened: boolean) => void; /** What the press shows, and what it comes to. */ more?: { label: string; words?: string } | false; aside?: ReactNode; buttons: ReactNode; children?: ReactNode };

/**
 * One slim row: its badge, its title, then its reason muted beside its buttons. A tap anywhere on it shows the rest of
 * its words, and `children` under them.
 */
function Row({ offer, line, live = false, whole = false, error, terms, opened, onOpened, more, aside, buttons, children }: Slim) {
  const link = terms ? termsLink(terms) : null;
  const toggle = () => (haptic.soft(), onOpened(!opened));
  const lines = opened ? undefined : whole || error ? 2 : 1;
  return (
    <View>
      {/* Not one element to VoiceOver, which reaches each button in it. */}
      <Pressable accessible={false} onPress={toggle} style={s.row}>
        <OfferMark offer={offer} small />
        <View style={s.words}>
          <View style={s.line}>
            <Text style={s.title} numberOfLines={opened ? undefined : 1}>{offer.title}</Text>
            {aside}
            {more ? (
              <Pressable accessibilityRole="button" accessibilityLabel={more.words ? `${more.label}: ${more.words}` : more.label} accessibilityState={{ expanded: opened }} hitSlop={(touch - 20) / 2} onPress={toggle} style={s.more}>
                {more.words ? <Text style={[s.why, s.shrink]} numberOfLines={1}>{more.words}</Text> : null}
                <View style={opened && s.turned}><RowIcon icon={ChevronDown} size={13} /></View>
              </Pressable>
            ) : null}
          </View>
          <View style={s.foot}>
            <View style={s.says}>
              {error ? <Text style={[s.why, { color: color.destructive }]} accessibilityRole="alert" numberOfLines={lines}>{error}</Text> : live ? <Live style={s.why}>{line}</Live> : line ? <Text style={s.why} numberOfLines={lines}>{line}</Text> : null}
              {link ? <Text style={[s.why, { color: color.link }]} accessibilityRole="link" onPress={() => void Linking.openURL(link.url)}>{link.words}</Text> : null}
            </View>
            {buttons}
          </View>
        </View>
      </Pressable>
      {opened && more ? <View style={s.panel}>{children}</View> : null}
    </View>
  );
}

const NotNow = ({ busy, send }: Pressed) => <DialogButton title={W.notNow} variant="quiet" size="sm" disabled={busy !== null} onPress={() => send("decline")} />;

/** Its details behind one press, and the accept. Its secrets go with it once it's accepted. */
function OpenForm({ session, ...pressed }: Pressed & { session: string }) {
  const { offer, busy, error, send } = pressed;
  const of = useOfferFields(session, offer);
  const [opened, setOpened] = useKept(`offer:${offer.id}`);
  return (
    <Row
      offer={offer}
      line={offerLine(offer)}
      error={error ?? offer.error}
      terms={offer.terms}
      opened={opened}
      onOpened={setOpened}
      more={offer.fields.length > 0 && { label: W.details, words: of.summary }}
      buttons={
        <>
          <NotNow {...pressed} />
          {/* What it can't go on without is asked for first. */}
          <DialogButton title={offer.accept} size="sm" disabled={busy !== null || (opened && of.missing)} busy={busy === "accept"} onPress={() => (of.missing ? setOpened(true) : send("accept", of.all()))} />
        </>
      }
    >
      <Fields of={of} locked={busy !== null} />
    </Row>
  );
}

/** Running or failed: the step it's at, alone on its line; the full list only when opened. */
function Started(pressed: Pressed) {
  const { offer, busy, error, send } = pressed;
  const [opened, setOpened] = useKept(`offer:${offer.id}:steps`);
  const failed = offer.state === "failed";
  const at = stepAt(offer);
  const waits = !failed && at?.state === "waiting" ? at : undefined;
  // A code can be typed on any device; a page without one, a system switch and the app's own dialogs are the computer's.
  const page = waits?.code && waits.open?.kind === "url" && /^https:\/\//i.test(waits.open.target) ? waits.open : null;
  return (
    <Row
      offer={offer}
      line={failed ? "" : waits?.open && !page ? `${stepWords(offer)}. ${W.onComputer}` : stepWords(offer)}
      live={!failed && !waits}
      whole={!!waits}
      error={error ?? (failed ? failedWords(offer) : null)}
      opened={opened}
      onOpened={setOpened}
      more={listsSteps(offer) && { label: W.steps }}
      aside={
        page ? (
          <View style={s.code}>
            <Text style={s.codeText} selectable>{waits!.code}</Text>
            <CopyButton text={waits!.code!} copied={W.copied} size="xs" />
          </View>
        ) : null
      }
      buttons={
        failed ? (
          <>
            <NotNow {...pressed} />
            <DialogButton title={W.retry} size="sm" disabled={busy !== null} busy={busy === "retry"} onPress={() => send("retry")} />
          </>
        ) : (
          <>
            <DialogButton title={W.cancel} variant="quiet" size="sm" disabled={busy !== null} busy={busy === "cancel"} onPress={() => send("cancel")} />
            {page ? <DialogButton title={page.label} size="sm" onPress={() => void Linking.openURL(page.target)} /> : null}
          </>
        )
      }
    >
      <View style={s.steps}>
        {offer.steps.map((step) => (
          <View key={step.id} style={s.step}>
            <Glyph><Mark state={step.state} /></Glyph>
            <View style={s.says}>
              <Text style={[s.stepText, (step.state === "waiting" || step.state === "failed") && { color: color.foreground }]}>{step.label}</Text>
              {step.state === "failed" ? <ErrorLine error={step.detail} xs /> : step.detail ? <Text style={s.why}>{step.detail}</Text> : null}
            </View>
          </View>
        ))}
      </View>
    </Row>
  );
}

function Mark({ state }: { state: OfferStep["state"] }) {
  if (state === "running") return <Spin><RowIcon icon={Spinner} size={13} /></Spin>;
  if (state === "done") return <RowIcon icon={Check} size={13} tint={color.success} />;
  if (state === "failed") return <RowIcon icon={X} size={13} tint={color.destructive} />;
  return <StateDot tone={state === "waiting" ? "needs" : "off"} />;
}

/** Its words start after its 20 badge. */
const INDENT = space(3.5) + 20 + space(2.5);
const s = StyleSheet.create({
  row: { flexDirection: "row", gap: space(2.5), paddingHorizontal: space(3.5), paddingVertical: space(2) },
  words: { flex: 1, minWidth: 0 },
  line: { flexDirection: "row", alignItems: "center", gap: space(2) },
  shrink: { flexShrink: 1 },
  // The title stays whole before what its details come to.
  title: { flexGrow: 1, flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: fontWeight.medium, color: color.foreground },
  why: { fontSize: 13, lineHeight: 18, color: color.quietForeground },
  more: { flexDirection: "row", alignItems: "center", gap: space(1), flexShrink: 100, minWidth: 0 },
  turned: { transform: [{ rotate: "180deg" }] },
  // At a large text size the buttons go under the words.
  foot: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", columnGap: space(1) },
  says: { flex: 1, minWidth: 96 },
  panel: { paddingLeft: INDENT, paddingRight: space(3.5), paddingBottom: space(2) },
  steps: { gap: space(1.5) },
  step: { flexDirection: "row", gap: space(1.5) },
  stepText: { fontSize: 14, lineHeight: 20, color: color.mutedForeground },
  code: { flexDirection: "row", alignItems: "center", gap: space(1), paddingLeft: space(2), borderRadius: radius.capsule, backgroundColor: color.fill },
  codeText: { fontFamily: mono, fontSize: 13, lineHeight: 20, color: color.foreground },
  settled: { gap: space(2) },
  pastRow: { paddingHorizontal: space(3.5), paddingVertical: space(2) },
  // Undo takes a finger.
  undoes: { minHeight: touch, justifyContent: "center" },
  past: { gap: space(1) },
  pastLine: { flexDirection: "row", alignItems: "center", gap: space(2.5) },
  under: { paddingLeft: 20 + space(2.5) },
  settledWords: { flex: 1, minWidth: 0, flexDirection: "row" },
  result: { flexShrink: 0, maxWidth: "65%" },
});
