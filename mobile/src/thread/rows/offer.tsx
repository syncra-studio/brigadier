// Setup and suggestion cards in the thread, after the desktop's offer/card.tsx, with the phone's own controls. What only
// the computer can do says so.
import { Children, type ReactNode, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { Linking, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { Frame } from "../../../../app/shared/client";
import type { Offer, OfferAct, OfferStep } from "../../../../app/shared/offer";
import { failedWords, isCard, listsSteps, OFFER_WORDS as W, offerLine, pastWords, stepAt, stepWords, termsLink, useOffer, useOfferFields, useOfferStates } from "../../../../app/shared/offer-state";
import { failure } from "../../../../app/shared/session/run";
import { store } from "../../../../app/shared/store";
import type { Item } from "../../../../app/shared/thread";
import { Check, ChevronDown, Spinner, X } from "../../../../app/ui/src/icons";
import { signed } from "../../act/act";
import { confirm } from "../../ask";
import { CopyButton, DialogButton } from "../../Button";
import { Spin } from "../../compose/motion";
import { haptic } from "../../haptics";
import { Card, Reveal } from "../../kit";
import { StateDot } from "../../StateDot";
import { color, fontWeight, mono, space, touch } from "../../theme";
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

/** The one card open to its details, on the whole phone: opening another shuts it. */
const openCard = store<string | null>(null);
function useOpened(offer: Offer): [boolean, (opened: boolean) => void] {
  // A card opened to its details shuts as it starts.
  const key = `${useThreadSession().id}:${offer.id}:${offer.state === "open" ? "details" : "steps"}`;
  return [useSyncExternalStore(openCard.subscribe, () => openCard.get() === key), (opened) => openCard.set(opened ? key : null)];
}

/** The cards put up one after another, in one box as Settings' rows; once all are settled, plain lines. */
export function OfferRow({ items }: { items: Extract<Item, { kind: "offer" }>[] }) {
  const { id } = useThreadSession();
  const boxed = useOfferStates(id, items.map((item) => item.offer)).some(isCard);
  const rows = items.map((item) => <OfferCard key={item.id} offer={item.offer} boxed={boxed} />);
  return boxed ? <Card inset={WORDS}>{rows}</Card> : <View>{rows}</View>;
}

function OfferCard({ offer, boxed }: { offer: Offer; boxed: boolean }) {
  const { id, mac } = useThreadSession();
  const { state, busy, error, send } = useOffer(id, offer, (args) => signed(args, undefined, mac), words);
  const pressed: Pressed = { offer, busy, error, send: (act, fields) => void send(act, fields) };
  if (!isCard(state)) return <View style={boxed && s.pad}><Past {...pressed} words={pastWords(offer, state)} /></View>;
  return <View style={s.pad}>{state === "open" ? <OpenForm {...pressed} session={id} /> : <Started {...pressed} />}</View>;
}

/** Settled: one quiet line; while Rust has a way back, a row with it at its end. */
function Past({ offer, words, busy, error, send }: Pressed & { words: string }) {
  // No tooltip here: what stays is said before it goes.
  const undo = async () => (!offer.keeps || (await confirm({ title: `${offer.undo}?`, body: offer.keeps, confirm: offer.undo! }))) && send("undo");
  if (offer.state !== "done" || !offer.undo)
    return (
      <View style={s.settled}>
        <OfferMark offer={offer} small />
        <Text style={[s.why, s.fill]} numberOfLines={2}>{offer.title} · {words}</Text>
      </View>
    );
  return (
    <>
      <Row offer={offer} line={words} quiet error={error} button={<DialogButton title={offer.undo} variant="soft" busy={busy !== null} onPress={() => void undo()} />} />
      {offer.next ? <View style={s.next}><RaiseAction to={{ feature: offer.next.feature }} label={offer.next.label} /></View> : null}
    </>
  );
}

/** The width its button may ask for: "Add to Favorites" is Add while the row is shut, its whole words once open. */
const short = (label: string) => /^(Add|Save|Open)\b/.exec(label)?.[0] ?? label;

type RowProps = { offer: Offer; line?: string | null; live?: boolean; quiet?: boolean; error?: string | null; opened?: boolean; onOpened?: (opened: boolean) => void; button?: ReactNode; children?: ReactNode };

/**
 * One row: its badge, its title over one short line, and one button at the end, beside the press that opens it. Open,
 * its whole words and `children`, which hold every button.
 */
function Row({ offer, line, live = false, quiet = false, error, opened = false, onOpened, button, children }: RowProps) {
  // At a large text size the button goes under the words.
  const stack = useWindowDimensions().fontScale >= 1.35;
  const lines = opened ? undefined : stack ? 2 : 1;
  const said = error || line;
  // At the thread's end what opens pushes the row up, so it's brought back whole from under the bar.
  const box = useRef<React.ComponentRef<typeof View>>(null);
  const reveal = useContext(Reveal);
  useEffect(() => void (opened && box.current && reveal?.(box.current)), [opened, reveal]);
  return (
    <View ref={box} collapsable={false}>
      <View style={[s.row, stack && s.stack]}>
        <Pressable
          accessibilityRole={onOpened && "button"}
          accessibilityLabel={[offer.title, said].filter(Boolean).join(". ")}
          accessibilityState={onOpened && { expanded: opened }}
          onPress={onOpened && (() => (haptic.soft(), onOpened(!opened)))}
          style={({ pressed }) => [s.press, !stack && s.fill, pressed && onOpened && s.pressed]}
        >
          <OfferMark offer={offer} />
          <View style={s.words}>
            <Text style={[s.title, quiet && { color: color.mutedForeground }]} numberOfLines={lines}>{offer.title}</Text>
            {opened ? null : (
              <View style={s.under}>
                {error ? <Text style={[s.why, s.shrink, { color: color.destructive }]} accessibilityRole="alert" numberOfLines={lines}>{error}</Text> : live ? <Live style={s.why}>{line}</Live> : said ? <Text style={[s.why, s.shrink]} numberOfLines={lines}>{line}</Text> : null}
                {onOpened ? <RowIcon icon={ChevronDown} size={13} /> : null}
              </View>
            )}
          </View>
          {opened ? <View style={s.turned}><RowIcon icon={ChevronDown} size={13} /></View> : null}
        </Pressable>
        {opened ? null : button}
      </View>
      {opened ? (
        <View style={s.open}>
          {said ? <Text style={[s.reason, error ? { color: color.destructive } : null]} accessibilityRole={error ? "alert" : undefined}>{said}</Text> : null}
          {children}
        </View>
      ) : null}
    </View>
  );
}

/** An open card's buttons, side by side in halves; one alone takes the line. */
const Buttons = ({ children }: { children: ReactNode }) => <View style={s.buttons}>{Children.toArray(children).map((each, at) => <View key={at} style={s.fill}>{each}</View>)}</View>;

const NotNow = ({ busy, send }: Pressed) => <DialogButton title={W.notNow} variant="soft" size="card" disabled={busy !== null} onPress={() => send("decline")} />;

/** Its details behind one press, and the accept. Its secrets go with it once it's accepted. */
function OpenForm({ session, ...pressed }: Pressed & { session: string }) {
  const { offer, busy, error, send } = pressed;
  const of = useOfferFields(session, offer);
  const [opened, setOpened] = useOpened(offer);
  const link = offer.terms ? termsLink(offer.terms) : null;
  const accept = () => send("accept", of.all());
  return (
    <Row
      offer={offer}
      line={opened ? offerLine(offer) : of.summary || offerLine(offer)}
      error={error ?? offer.error}
      opened={opened}
      onOpened={setOpened}
      // What it can't go on without is asked for first, and what accepting agrees to is read first.
      button={<DialogButton title={short(offer.accept)} disabled={busy !== null} busy={busy === "accept"} onPress={() => (of.missing || offer.terms ? setOpened(true) : accept())} />}
    >
      {link ? <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(link.url)} style={s.link}><Text style={[s.reason, { color: color.link }]}>{link.words}</Text></Pressable> : null}
      <Fields of={of} locked={busy !== null} />
      <Buttons>
        <NotNow {...pressed} />
        <DialogButton title={offer.accept} size="card" disabled={busy !== null || of.missing} busy={busy === "accept"} onPress={accept} />
      </Buttons>
    </Row>
  );
}

/** Running or failed: the step it's at, alone under its title; the full list, and the way out, only when opened. */
function Started(pressed: Pressed) {
  const { offer, busy, error, send } = pressed;
  const [opened, setOpened] = useOpened(offer);
  const failed = offer.state === "failed";
  const at = stepAt(offer);
  const waits = !failed && at?.state === "waiting" ? at : undefined;
  // A page can be opened on any device; a system switch and the app's own dialogs are the computer's.
  const page = waits?.code && waits.open?.kind === "url" && /^https:\/\//i.test(waits.open.target) ? waits.open : null;
  const away = waits?.open && !page;
  const go = page && (() => void Linking.openURL(page.target));
  const retry = () => send("retry");
  return (
    <Row
      offer={offer}
      line={failed ? null : page && !opened ? `Code ${waits!.code}` : away ? (opened ? `${stepWords(offer)}. ${W.onComputer}` : W.onComputer) : stepWords(offer)}
      live={!failed && !waits}
      error={error ?? (failed ? failedWords(offer) : null)}
      opened={opened}
      onOpened={setOpened}
      button={failed ? <DialogButton title={W.retry} disabled={busy !== null} busy={busy === "retry"} onPress={retry} /> : page && go ? <DialogButton title={short(page.label)} onPress={go} /> : null}
    >
      {page ? (
        <View style={s.code}>
          <Text style={s.codeText} selectable>{waits!.code}</Text>
          <CopyButton text={waits!.code!} copied={W.copied} size="code" />
        </View>
      ) : null}
      {listsSteps(offer) ? (
        <View style={s.steps}>
          {offer.steps.map((step) => (
            <View key={step.id} style={s.step}>
              <Glyph><Mark state={step.state} /></Glyph>
              <View style={s.fill}>
                <Text style={[s.stepText, (step.state === "waiting" || step.state === "failed") && { color: color.foreground }]}>{step.label}</Text>
                {/* Why it failed is said already, over the list. */}
                {step.detail && step.state !== "failed" ? <Text style={s.why}>{step.detail}</Text> : null}
              </View>
            </View>
          ))}
        </View>
      ) : null}
      {failed ? (
        <Buttons>
          <NotNow {...pressed} />
          <DialogButton title={W.retry} size="card" disabled={busy !== null} busy={busy === "retry"} onPress={retry} />
        </Buttons>
      ) : (
        <Buttons>
          <DialogButton title={W.cancel} variant="soft" size="card" disabled={busy !== null} busy={busy === "cancel"} onPress={() => send("cancel")} />
          {page && go ? <DialogButton title={page.label} size="card" onPress={go} /> : null}
        </Buttons>
      )}
    </Row>
  );
}

function Mark({ state }: { state: OfferStep["state"] }) {
  if (state === "running") return <Spin><RowIcon icon={Spinner} size={13} /></Spin>;
  if (state === "done") return <RowIcon icon={Check} size={13} tint={color.success} />;
  if (state === "failed") return <RowIcon icon={X} size={13} tint={color.destructive} />;
  return <StateDot tone={state === "waiting" ? "needs" : "off"} />;
}

/** Where the words start, past the badge. */
const WORDS = space(3.5) + 34 + space(3);
const s = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  pad: { paddingHorizontal: space(3.5) },
  // Every press here is a finger's 44 at least and 8 clear of the next: 4 over and under each row's, 16 before the
  // button, whose own reach is 8 past its box.
  row: { flexDirection: "row", alignItems: "center", gap: space(4), minHeight: 60, paddingVertical: space(1) },
  stack: { flexDirection: "column", alignItems: "stretch", paddingBottom: space(3) },
  press: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 52 },
  pressed: { opacity: 0.6 },
  words: { flex: 1, minWidth: 0, gap: 1 },
  title: { fontSize: 15, lineHeight: 20, fontWeight: fontWeight.medium, color: color.foreground },
  under: { flexDirection: "row", alignItems: "center", gap: space(1) },
  shrink: { flexShrink: 1 },
  why: { fontSize: 13, lineHeight: 18, color: color.quietForeground },
  turned: { transform: [{ rotate: "180deg" }] },
  open: { gap: space(2), paddingBottom: space(3) },
  reason: { fontSize: 15, lineHeight: 20, color: color.mutedForeground },
  link: { minHeight: touch, justifyContent: "center" },
  buttons: { flexDirection: "row", gap: space(2.5) },
  steps: { gap: space(2) },
  step: { flexDirection: "row", gap: space(1.5) },
  stepText: { fontSize: 15, lineHeight: 20, color: color.mutedForeground },
  code: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: touch, paddingRight: space(1) },
  codeText: { fontFamily: mono, fontSize: 20, lineHeight: 26, color: color.foreground },
  settled: { flexDirection: "row", alignItems: "center", gap: space(2.5), paddingVertical: space(2) },
  // Under the words, clear of Undo's reach.
  next: { paddingLeft: 34 + space(3), paddingTop: space(3), paddingBottom: space(4) },
});
