// Setup and suggestion cards in the thread, after the desktop's offer/card.tsx, with the phone's own controls. What only
// the computer can do says so.
import { type ReactNode, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { Linking, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { Frame } from "../../../../app/shared/client";
import type { Offer, OfferAct, OfferStep } from "../../../../app/shared/offer";
import { failedWords, isCard, listsSteps, OFFER_WORDS as W, offerLine, pastWords, quietAct, stepAt, stepWords, termsLink, useOffer, useOfferFields } from "../../../../app/shared/offer-state";
import { failure } from "../../../../app/shared/session/run";
import { store } from "../../../../app/shared/store";
import type { Item } from "../../../../app/shared/thread";
import { Check, ChevronDown, Spinner, X } from "../../../../app/ui/src/icons";
import { signed } from "../../act/act";
import { confirm } from "../../ask";
import { CopyButton, DialogButton } from "../../Button";
import { Spin } from "../../compose/motion";
import { haptic } from "../../haptics";
import { Reveal } from "../../kit";
import { StateDot } from "../../StateDot";
import { color, fontWeight, mono, radius, space, text, touch } from "../../theme";
import { useThreadSession } from "../session-context";
import { Fields } from "./offer-fields";
import { LARGE, OfferMark } from "./offer-look";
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

/** The cards put up one after another, each in its own box. */
export const OfferRow = ({ items }: { items: Extract<Item, { kind: "offer" }>[] }) => <View style={s.cards}>{items.map((item) => <OfferCard key={item.id} offer={item.offer} />)}</View>;

function OfferCard({ offer }: { offer: Offer }) {
  const { id, mac } = useThreadSession();
  const { state, busy, error, send } = useOffer(id, offer, (args) => signed(args, undefined, mac), words);
  const pressed: Pressed = { offer, busy, error, send: (act, fields) => void send(act, fields) };
  if (!isCard(state)) return <Past {...pressed} words={pastWords(offer, state)} />;
  return state === "open" ? <OpenForm {...pressed} session={id} /> : <Started {...pressed} />;
}

/** Settled: one quiet line, with the way back at its end while Rust has one. */
function Past({ offer, words, busy, error, send }: Pressed & { words: string }) {
  // No tooltip here: what stays is said before it goes.
  const undo = async () => (!offer.keeps || (await confirm({ title: `${offer.undo}?`, body: offer.keeps, confirm: offer.undo! }))) && send("undo");
  const done = offer.state === "done";
  return (
    <View>
      <View style={[s.settled, done && offer.undo ? { minHeight: touch } : null]}>
        <OfferMark offer={offer} small />
        <Text style={[s.quiet, s.fill]}>{offer.title} · {words}</Text>
        {done && offer.undo ? <DialogButton title={offer.undo} variant="ghost" busy={busy !== null} onPress={() => void undo()} /> : null}
      </View>
      <ErrorLine error={error} />
      {done && offer.next ? <View style={s.next}><RaiseAction to={{ feature: offer.next.feature }} label={offer.next.label} /></View> : null}
    </View>
  );
}

type Act = { title: string; busy?: boolean; disabled?: boolean; onPress: () => void };
type BoxProps = {
  offer: Offer;
  line: string | null | undefined;
  live?: boolean;
  error?: string | null;
  /** Shown inline under the line so the user can read it before tapping accept. */
  terms?: ReactNode;
  /** Stands whether it's open or not. */
  code?: ReactNode;
  /** What its details come to, on the press that opens `children`; without one nothing opens. */
  detail?: string | null;
  opened: boolean;
  onOpened: (opened: boolean) => void;
  /** The way out: beside `main`, or behind the details when `main` has their line. */
  out: Act;
  main?: Act | null;
  children?: ReactNode;
};

/**
 * One card: its badge, its title over its reason, then its details and its button on one line. Open, the details sit in
 * place over both buttons, in halves.
 */
function Box({ offer, line, live = false, error, terms, code, detail, opened, onOpened, out, main, children }: BoxProps) {
  // At a large text size nothing shares a line but the two buttons, and live words wrap, which a shimmer can't.
  const large = useWindowDimensions().fontScale >= LARGE;
  const open = opened && !!detail;
  // At the thread's end what opens pushes the card up, so it's brought back whole from under the bar.
  const box = useRef<React.ComponentRef<typeof View>>(null);
  const reveal = useContext(Reveal);
  useEffect(() => void (open && box.current && reveal?.(box.current)), [open, reveal]);
  const halves = open || large;
  const button = (act: Act, first: boolean) => (
    <View style={halves && s.fill}>
      <DialogButton {...act} size={halves ? "card" : "row"} variant={first ? "default" : halves || !main ? "soft" : "ghost"} />
    </View>
  );
  const buttons = (
    <View style={[s.buttons, !halves && s.end]}>
      {open || !detail || !main ? button(out, false) : null}
      {main ? button(main, true) : null}
    </View>
  );
  return (
    <View ref={box} collapsable={false} style={s.box}>
      <View style={s.head}>
        <View style={s.badge}><OfferMark offer={offer} /></View>
        <View style={s.fill}>
          <Text style={s.title}>{offer.title}</Text>
          {error ? <Text style={[s.why, { color: color.destructive }]} accessibilityRole="alert">{error}</Text> : live && !large ? <Live style={s.why}>{line}</Live> : line ? <Text style={s.why}>{line}</Text> : null}
          {terms}
        </View>
      </View>
      {code}
      <View style={[s.foot, large && s.stack]}>
        {detail ? (
          <Pressable accessibilityRole="button" accessibilityLabel={detail === W.steps || detail === W.details ? detail : `${W.details}: ${detail}`} accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), onOpened(!opened))} style={({ pressed }) => [s.detail, !large && s.fill, pressed && s.pressed]}>
            <Text style={s.summary} numberOfLines={large ? 2 : 1}>{detail}</Text>
            <View style={open && s.turned}><RowIcon icon={ChevronDown} size={13} /></View>
          </Pressable>
        ) : null}
        {open ? null : buttons}
      </View>
      {open ? <View style={s.open}>{children}{buttons}</View> : null}
    </View>
  );
}

/** Its details behind one press, and the accept. Its secrets go with it once it's accepted. */
function OpenForm({ session, ...pressed }: Pressed & { session: string }) {
  const { offer, busy, error, send } = pressed;
  const of = useOfferFields(session, offer);
  const [opened, setOpened] = useOpened(offer);
  const link = offer.terms ? termsLink(offer.terms) : null;
  // What it can't go on without is asked for first.
  const first = !opened && of.missing;
  return (
    <Box
      offer={offer}
      line={offerLine(offer)}
      error={error ?? offer.error}
      terms={link ? <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(link.url)} style={s.link}><Text style={[s.why, { color: color.link }]}>{link.words}</Text></Pressable> : null}
      detail={of.asked.length ? of.summary || W.details : null}
      opened={opened}
      onOpened={setOpened}
      out={{ title: W.notNow, disabled: busy !== null, onPress: () => send("decline") }}
      main={{ title: offer.accept, disabled: busy !== null || (of.missing && !first), busy: busy === "accept", onPress: () => (first ? setOpened(true) : send("accept", of.all())) }}
    >
      <Fields of={of} locked={busy !== null} />
    </Box>
  );
}

/** Running or failed: the step it's at under its title; the full list only when opened. */
function Started({ offer, busy, error, send }: Pressed) {
  const [opened, setOpened] = useOpened(offer);
  const failed = offer.state === "failed";
  const at = stepAt(offer);
  const waits = !failed && at?.state === "waiting" ? at : undefined;
  // A page can be opened on any device; a system switch and the app's own dialogs are the computer's.
  const page = waits?.code && waits.open?.kind === "url" && /^https:\/\//i.test(waits.open.target) ? waits.open : null;
  const away = waits?.open && !page;
  return (
    <Box
      offer={offer}
      line={failed ? null : away ? `${stepWords(offer)}. ${W.onComputer}` : stepWords(offer)}
      live={!failed && !waits}
      error={error ?? (failed ? failedWords(offer) : null)}
      code={page ? (
        <View style={s.code}>
          <Text style={s.codeText} selectable>{waits!.code}</Text>
          <CopyButton text={waits!.code!} copied={W.copied} size="code" />
        </View>
      ) : null}
      detail={listsSteps(offer) ? W.steps : null}
      opened={opened}
      onOpened={setOpened}
      out={quietAct(offer) === "decline" ? { title: W.notNow, disabled: busy !== null, onPress: () => send("decline") } : { title: W.cancel, disabled: busy !== null, busy: busy === "cancel", onPress: () => send("cancel") }}
      main={failed ? { title: W.retry, disabled: busy !== null, busy: busy === "retry", onPress: () => send("retry") } : page && { title: page.label, onPress: () => void Linking.openURL(page.target) }}
    >
      <View style={s.steps}>
        {offer.steps.map((step) => (
          <View key={step.id} style={s.step}>
            <Glyph><Mark state={step.state} /></Glyph>
            <View style={s.fill}>
              <Text style={[s.why, (step.state === "waiting" || step.state === "failed") && { color: color.foreground }]}>{step.label}</Text>
              {/* Why it failed is said already, over the list. */}
              {step.detail && step.state !== "failed" ? <Text style={s.quiet}>{step.detail}</Text> : null}
            </View>
          </View>
        ))}
      </View>
    </Box>
  );
}

function Mark({ state }: { state: OfferStep["state"] }) {
  if (state === "running") return <Spin><RowIcon icon={Spinner} size={13} /></Spin>;
  if (state === "done") return <RowIcon icon={Check} size={13} tint={color.success} />;
  if (state === "failed") return <RowIcon icon={X} size={13} tint={color.destructive} />;
  return <StateDot tone={state === "waiting" ? "needs" : "off"} />;
}

/** Where the words start, past the badge. */
const WORDS = 36 + space(3);
// Every press is a finger's 44 at least and 8 clear of the next: a 36 button's own reach is 4 past its box.
const s = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  cards: { gap: space(2) },
  box: { paddingHorizontal: space(3.5), paddingTop: space(3), paddingBottom: space(2.5), borderRadius: radius.settings, borderWidth: StyleSheet.hairlineWidth, borderColor: color.divider, backgroundColor: color.fillSubtle },
  head: { flexDirection: "row", alignItems: "flex-start", gap: space(3) },
  badge: { minHeight: touch, justifyContent: "center" },
  title: { ...text.base, fontWeight: fontWeight.medium, color: color.foreground },
  why: { ...text.sm, color: color.mutedForeground },
  quiet: { ...text.label, color: color.quietForeground },
  foot: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: touch, marginTop: space(1.5), paddingLeft: WORDS },
  stack: { flexDirection: "column", alignItems: "stretch", gap: space(2), paddingLeft: 0 },
  detail: { flexDirection: "row", alignItems: "center", gap: space(1), minHeight: touch },
  summary: { ...text.sm, flexShrink: 1, color: color.foreground },
  pressed: { opacity: 0.6 },
  turned: { transform: [{ rotate: "180deg" }] },
  open: { gap: space(2), paddingTop: space(1), paddingBottom: space(1) },
  buttons: { flexDirection: "row", alignItems: "center", gap: space(2.5) },
  end: { marginLeft: "auto", gap: space(4) },
  link: { minHeight: touch, justifyContent: "center" },
  steps: { gap: space(2), paddingBottom: space(1) },
  step: { flexDirection: "row", gap: space(1.5) },
  code: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: touch, marginTop: space(1.5), paddingLeft: WORDS, paddingRight: space(1) },
  codeText: { fontFamily: mono, fontSize: 20, lineHeight: 26, color: color.foreground },
  settled: { flexDirection: "row", alignItems: "center", gap: space(2.5) },
  // Under the words, clear of Undo's reach.
  next: { minHeight: touch, justifyContent: "center", marginTop: space(2), paddingLeft: 20 + space(2.5) },
});
