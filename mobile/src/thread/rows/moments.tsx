// Sessions started and forked, images, mockups, Overnight and messages to other sessions, after the desktop's
// components/thread/{started,forked-from,image}.tsx, session/{side,fork}.tsx, mockup/{live,row}.tsx,
// sessions/overnight-row.tsx and peers/{live,rows}.tsx.
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { openLink } from "../../browser/links";
import { buildOptionMessage, type Mockup, type MockupOption, mockupTarget, optionCount, optionPicture } from "../../../../app/shared/mockup";
import { exchangeWords, HOPS_STOPPED, peerExchange, peerOf, RATE_STOPPED, sessionSendWords, UNSURE } from "../../../../app/shared/peers";
import { plainText } from "../../../../app/shared/draft";
import { RECEIPT_WORDS } from "../../../../app/shared/overnight";
import { changeWords, type Item, MORNING_WORDS, morningOutcome, nextWords } from "../../../../app/shared/thread";
import { duration, FORKED_FROM, forkedAfter, forkedSource, hhmm, IMAGE_WORDS, STARTED_STATUS, startedStatus, startedWords, startError, startFailed, tooBigToCopy } from "../../../../app/shared/words";
import { lists, thread } from "../../mac/mac";
import { ReplyImages } from "../../powers/View";
import { ReceiptPanel, VerdictPill } from "../../sheets/Morning";
import { sheet } from "../../sheets/open";
import { DialogButton } from "../../Button";
import { forMac, wordsInto } from "../../compose/state";
import { color, fontWeight, radius, space, text } from "../../theme";
import { ThreadImage } from "../Image";
import { Markdown } from "../Markdown";
import { BranchAlt, Chat, Check, Clock, Grid, ImageSquare, Moon, Shuffle, Sun, XCircleFilled } from "../../../../app/ui/src/icons";
import { Chevron, Divider, ErrorLine, Glyph, Line, Live, Opening, RowIcon, s, useKept } from "./parts";

const rowsNow = () => lists.get().rows;
const useRows = () => useSyncExternalStore(lists.subscribe, rowsNow);

/**
 * A session this one's message started [D204, D206]: "Starting a new session", then "Started a new session from
 * main · Add a retry · Working", or "Couldn’t start the session · …". Open and Put back are the Mac's.
 */
export function StartedLine({ item }: { item: Extract<Item, { kind: "started" }> }) {
  const row = useRows().find((each) => each.id === item.session);
  if (item.state === "failed") return <ErrorLine error={startFailed(item.title ?? "", startError(item))} />;
  const title = row?.title || item.title || "";
  const words = startedWords(item.state === "starting", item.base);
  // A deleted session shows no status [D204].
  const status = item.state === "started" && row ? startedStatus(row) : undefined;
  // A no-break space before each dot, so a wrapped line never starts at one.
  const line = title ? `${words} · ${title}` : words;
  if (item.state === "starting") return <Divider live>{line}</Divider>;
  return (
    <Divider>
      {line}
      {status && (
        <>
          {" · "}
          <Text style={status === "working" ? { color: color.liveText } : undefined}>{STARTED_STATUS[status]}</Text>
        </>
      )}
    </Divider>
  );
}

/** The quiet line where a fork starts: "Forked from ‹source› · works in a new worktree"; a gone source reads "another session" [D48]. */
export function ForkedLine({ item }: { item: Extract<Item, { kind: "forked" }> }) {
  const source = useRows().find((each) => each.id === item.source);
  return (
    <View>
      <Line>
        <View style={s.glyph}><RowIcon icon={BranchAlt} /></View>
        <Text style={[s.row, s.shrink]} numberOfLines={1}>
          {FORKED_FROM} {source ? <Text style={{ color: color.foreground }}>{source.title}</Text> : forkedSource(item.where === null)}
          {forkedAfter(item.where, item.summary)}
        </Text>
      </Line>
      {/* The desktop's ⓘ: the phone has no hover, so its words show under the line. */}
      {item.leftOut.length > 0 && <Text style={[s.small, { paddingLeft: space(5.5) }]}>{tooBigToCopy(item.leftOut)}</Text>}
    </View>
  );
}

/** An image the agent makes [D289]: "Creating image" over a square while it's made, then the picture in its place. */
export function ImageRow({ item }: { item: Extract<Item, { kind: "image" }> }) {
  if (item.progress === "failed") return <ErrorLine error={item.error === "usageLimitExceeded" ? IMAGE_WORDS.limit : IMAGE_WORDS.failed} />;
  if (item.progress !== "done") {
    return (
      <View style={{ gap: space(2) }}>
        <Live style={text.sm}>{IMAGE_WORDS.making}</Live>
        <View accessibilityRole="image" accessibilityLabel={IMAGE_WORDS.making} style={st.picture} />
      </View>
    );
  }
  if (!item.attachment || !item.name) return <Text style={[text.sm, { color: color.mutedForeground }]}>{IMAGE_WORDS.missing}</Text>;
  return <ThreadImage attachment={item.attachment} label={item.prompt ?? "Image"} style={st.picture} />;
}

const openMockup = (target: string) => {
  const id = thread.get()?.id;
  if (id) sheet.set({ id, kind: "mockup", target });
};

function attachmentId(url: string | null | undefined): string | null {
  if (!url) return null;
  const parts = (url.split("?")[0] ?? "").split("/").filter(Boolean);
  return parts[0] === "attachment" && parts[2] ? parts[2] : null;
}

/** Build's message, sent plainly: never the answer to a question waiting on its card, which stays open. Its refusal, or null. */
export function sendBuild(owner: string, mockup: Mockup, option: MockupOption): Promise<string | null> {
  const args = ["mockup", owner, "send", buildOptionMessage(mockup, option), "--cid", crypto.randomUUID()];
  return forMac().run(args).then((reply) => (reply.ok ? null : String(reply.message ?? reply.error)));
}

export function MockupRow({ item }: { item: Extract<Item, { kind: "mockup" }> }) {
  const [error, setError] = useState<string | null>(null);
  const mockup = item.mockup;
  if (!mockup) {
    if (!item.text) return null;
    return (
      <Line>
        <View style={s.glyph}><RowIcon icon={ImageSquare} /></View>
        <Text style={[s.row, s.shrink]} numberOfLines={1}>{item.text}</Text>
      </Line>
    );
  }
  const owner = thread.get()?.id;
  const build = (key: string) => {
    const opt = mockup.items.find((each) => each.key === key);
    if (!owner || !opt) return;
    setError(null);
    void sendBuild(owner, mockup, opt).then(setError);
  };
  return (
    <View style={st.mockupCard}>
      <View style={st.mockupHead}>
        <RowIcon icon={Grid} />
        <Text style={[text.sm, { fontWeight: fontWeight.semibold, color: color.foreground, flex: 1 }]} numberOfLines={1}>
          {mockup.title} · {optionCount(mockup.items.length)}
        </Text>
        <DialogButton title={mockup.items.length === 1 ? "Open" : "Compare"} variant="link-blue" size="inline" onPress={() => openMockup(mockupTarget(mockup.id, mockup.items[0]?.key))} />
      </View>
      <View style={st.mockupGrid}>
        {mockup.items.map((opt) => {
          const att = attachmentId(optionPicture(opt));
          return (
            <View key={opt.key} style={st.mockupOpt}>
              <Pressable onPress={() => openMockup(mockupTarget(mockup.id, opt.key))} style={st.mockupThumb}>
                {att ? (
                  <ThreadImage owner={mockup.session || undefined} attachment={att} label={`${opt.key} · ${opt.name}`} style={st.mockupImg} />
                ) : (
                  <Text style={[text.xs, { color: color.mutedForeground }]}>Open preview</Text>
                )}
              </Pressable>
              <Text style={[text.sm, { fontWeight: fontWeight.medium, color: color.foreground }]} numberOfLines={1}>
                {opt.key} · {opt.name}{opt.recommended ? " · Recommended" : ""}
              </Text>
              {opt.why ? <Text style={[text.xs, { color: color.mutedForeground }]} numberOfLines={2}>{opt.why}</Text> : null}
              <View style={st.mockupActs}>
                <DialogButton title="Open" variant="secondary" size="sm" onPress={() => openMockup(mockupTarget(mockup.id, opt.key))} />
                {!item.inherited && (
                  <DialogButton title={mockup.items.length === 1 ? "Build this" : `Build ${opt.key}`} variant="default" size="sm" onPress={() => build(opt.key)} />
                )}
              </View>
            </View>
          );
        })}
      </View>
      <ErrorLine error={error} />
    </View>
  );
}

type Overnight = Extract<Item, { kind: "overnight" }>;
type Report = Extract<Overnight, { moment: "report" }>;


/** Overnight's moments in the thread: its start, and the morning's report. */
export function OvernightRow({ item }: { item: Overnight }) {
  return item.moment === "started" ? <Divider icon={Moon}>Overnight since {hhmm(item.at)}</Divider> : <Morning item={item} />;
}

/**
 * A part of the card in one line: its mark, its title cut to one line, opening to the whole title and its proof, as
 * the desktop's overnight-row. `end` is a few words after the title; `flush` leaves the opened part its own padding.
 */
function Row({ keep, mark, title, end, flush, children }: { keep: string; mark?: ReactNode; title: string; end?: string | null; flush?: boolean; children: ReactNode }) {
  const [open, setOpen] = useKept(keep);
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={({ pressed }) => [st.part, pressed && { opacity: 0.6 }]}>
        {mark ? <View style={st.mark}>{mark}</View> : null}
        <Text style={[text.label, st.grow, { color: color.foreground }, open && { fontWeight: fontWeight.medium }]} numberOfLines={open ? undefined : 1}>{title}</Text>
        {end ? <Text style={[text.xs, st.badge]}>{end}</Text> : null}
        <Chevron open={open} />
      </Pressable>
      {open && <View style={flush ? st.flush : [st.more, !mark && { paddingLeft: space(4) }]}>{children}</View>}
    </View>
  );
}

/** Rows with a hairline between them, inset 16, as the desktop's settings-rows. */
const Rows = ({ children }: { children: ReactNode[] }) => (
  <>
    {children.map((child, at) => (
      <View key={at}>
        {child}
        {at < children.length - 1 && <View style={st.rule} />}
      </View>
    ))}
  </>
);

/** A list's heading in the card: its words and count. */
const Heading = ({ title, count }: { title: string; count?: number }) => (
  <Text style={[text.xs, { fontWeight: fontWeight.medium, color: color.mutedForeground, paddingHorizontal: space(4), paddingTop: space(4), paddingBottom: space(1.5) }]}>
    {title}
    {count !== undefined ? ` ${count}` : ""}
  </Text>
);

const Quiet = ({ children }: { children: string }) => <Text style={[text.label, { color: color.mutedForeground }]}>{children}</Text>;

/** What could be done about a part, labelled, with its button under it. */
const Then = ({ label, words, action, on, onPress }: { label: string; words: string; action: string; on: boolean; onPress: () => void }) => (
  <View style={st.then}>
    <Text style={[text.xs, { fontWeight: fontWeight.medium, color: color.foreground }]}>{label}</Text>
    <Quiet>{words}</Quiet>
    <View style={{ alignItems: "flex-start" }}>
      <DialogButton title={action} size="sm" variant={on ? "ghost" : "soft"} onPress={onPress} />
    </View>
  </View>
);

/** What the open session's composer holds, for what the card has put there; and putting words in or taking them out. */
function useComposerWords() {
  const id = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  const { drafts } = forMac();
  const draft = useSyncExternalStore(drafts.onDraft, () => (id ? drafts.draftOf(id) : undefined));
  const typed = draft ? plainText(draft.parts) : "";
  const holds = (words: string) => typed.includes(words);
  return { holds, flip: (words: string) => id && wordsInto.set(holds(words) ? { id, take: words } : { id, put: words }) };
}

/**
 * The morning: the outcome in a sentence, then what isn't done, the night's decisions folded into one row, and what's
 * done, each part one line opening to its proof; a decision opens to Instead and Change to this.
 */
/** The open thread's Changes on the night `item` reports. */
const reviewNight = (item: Report) => {
  const id = thread.get()?.id;
  if (id) sheet.set({ id, kind: "changes", scope: `night:${item.at - item.ms}-${item.at}` });
};

function Morning({ item }: { item: Report }) {
  // What's asked for and changed is what the composer holds now: edited, sent or cleared, it's no longer.
  const { holds, flip } = useComposerWords();
  const owner = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  const changed = item.decided.filter((each) => holds(changeWords(each))).length;
  return (
    <View>
      <Divider icon={Sun}>{item.back === false ? "Ended" : "Back"} at {hhmm(item.at)}, after {duration(item.ms)}</Divider>
      <View style={st.card}>
        <View style={st.head}>
          <View style={{ gap: space(1) }}>
            <View style={st.facts}>
              <Text style={[text["2xl"], { color: color.foreground }]} accessibilityRole="header">Good morning</Text>
              {item.receipt ? <VerdictPill receipt={item.receipt} /> : null}
            </View>
            <Text style={[text.sm, { color: color.timelineTitle }]}>{morningOutcome(item.summary)}</Text>
          </View>
          <View style={st.facts}>
            {/* The night's changes in Changes, as the desktop's Review tab on its night. */}
            <DialogButton title="Review changes" size="sm" onPress={() => reviewNight(item)} />
            {item.url ? <DialogButton title="Try it" variant="soft" size="sm" onPress={() => openLink(item.url!)} /> : null}
            {owner ? <DialogButton title={RECEIPT_WORDS.compare} variant="soft" size="sm" onPress={() => sheet.set({ id: owner, kind: "morning" })} /> : null}
          </View>
          {item.facts.length > 0 ? <Text style={[text.xs, { color: color.mutedForeground }]}>{item.facts.join(" · ")}</Text> : null}
        </View>
        {owner && item.receipt ? <ReceiptPanel owner={owner} receipt={item.receipt} /> : null}
        {item.left.length > 0 && (
          <View>
            <Heading title={MORNING_WORDS.left} count={item.left.length} />
            {item.left.map((each, at) => (
              <Row key={at} keep={`${item.id}:left:${at}`} mark={<RowIcon icon={XCircleFilled} size={17} tint={color.warning} />} title={each.title}>
                <Quiet>{each.why}</Quiet>
                {each.next ? <Then label={MORNING_WORDS.next} words={each.next} action={holds(nextWords(each)) ? MORNING_WORDS.asked : MORNING_WORDS.ask} on={holds(nextWords(each))} onPress={() => flip(nextWords(each))} /> : null}
              </Row>
            ))}
          </View>
        )}
        {item.decided.length > 0 && (
          <View>
            <Heading title={MORNING_WORDS.decided} />
            <Row flush keep={`${item.id}:decided`} mark={<RowIcon icon={Shuffle} size={17} />} title={MORNING_WORDS.decisions(item.decided.length)} end={changed > 0 ? MORNING_WORDS.changingCount(changed) : null}>
              <View style={st.nested}>
                <Rows>
                  {item.decided.map((each, at) => (
                    <Row key={at} keep={`${item.id}:decided:${at}`} title={each.title} end={holds(changeWords(each)) ? MORNING_WORDS.changing : null}>
                      <Quiet>{each.why}</Quiet>
                      {each.other ? <Then label={MORNING_WORDS.instead} words={each.other} action={holds(changeWords(each)) ? MORNING_WORDS.keep : MORNING_WORDS.change} on={holds(changeWords(each))} onPress={() => flip(changeWords(each))} /> : null}
                    </Row>
                  ))}
                </Rows>
              </View>
            </Row>
          </View>
        )}
        {item.done.length > 0 && (
          <View>
            <Heading title={MORNING_WORDS.done} count={item.done.length} />
            {item.done.map((each, at) => (
              <Row key={at} keep={`${item.id}:done:${at}`} mark={<RowIcon icon={Check} size={17} tint={color.success} />} title={each.title}>
                <Quiet>{each.proof}</Quiet>
                {each.more ? (
                  <ReplyImages keep={`${item.id}:done:${at}:more`}>
                    <Markdown text={each.more} keep={`${item.id}:done:${at}:more`} style={{ ...text.label, color: color.mutedForeground }} />
                  </ReplyImages>
                ) : null}
              </Row>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

type Peer = Extract<Item, { kind: "peer" }>;

/** A message a chain's 9th hop or the rate limit held [D2034]: only the user lets it through, Send anyway. */
function HopStop({ item }: { item: Peer }) {
  const owner = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const send = () => {
    if (!owner) return;
    setState({ busy: true });
    void forMac().run(["peers", owner, "send", item.mid]).then((reply) => setState(reply.ok ? { busy: true } : { busy: false, error: String(reply.message ?? reply.error) }));
  };
  return (
    <View>
      <Line>
        <Glyph><RowIcon icon={Chat} /></Glyph>
        <Text style={[s.row, s.shrink]} numberOfLines={1}>{item.why === "rate" ? RATE_STOPPED : HOPS_STOPPED}</Text>
        <DialogButton title="Send anyway" variant="link-blue" size="inline" disabled={state.busy || !owner} onPress={send} />
      </Line>
      <ErrorLine error={state.error} />
    </View>
  );
}

/**
 * A message this session's agent sent another [D2034, D3014]: "Messaged Docs: …", or with a wait "Sent message to
 * Docs, waited for its reply", opening to the whole message; one the hop or rate limit held, with Send anyway. Opening a
 * session by its name is the Mac's.
 */
export function PeerRow({ item }: { item: Peer }) {
  const to = peerOf(item.to, useRows());
  if (item.state === "stopped") return <HopStop item={item} />;
  let head: ReactNode;
  let why: string | undefined;
  if (!item.wait || item.state === "refused") {
    const state = item.state === "dropped" ? "refused" : item.state;
    why = item.why ?? (state === "uncertain" ? UNSURE : undefined);
    const sent = state === "sent" && item.text;
    head = (
      <>
        <Glyph><RowIcon icon={Chat} /></Glyph>
        <Text style={[s.row, s.shrink]} numberOfLines={1}>
          <Text style={state === "sending" ? { color: color.liveText } : undefined}>{sessionSendWords(state)}</Text>
          <Text style={s.object}>{to.title}</Text>
          {sent ? ": " : null}
          {sent ? <Text style={s.object}>{item.text.split("\n", 1)[0]}</Text> : null}
        </Text>
      </>
    );
  } else {
    const exchange = peerExchange(item, to);
    const { parts, status, waiting } = exchangeWords(exchange);
    const icon = waiting ? Clock : Chat;
    const reasons = exchange.sends.flatMap((send) => (send.state.type === "refused" || send.state.type === "dropped" ? [send.state.reason] : []));
    why = reasons.length > 0 ? reasons.join("\n") : undefined;
    head = (
      <>
        <Glyph><RowIcon icon={icon} /></Glyph>
        <Text style={[s.row, s.shrink]} numberOfLines={1}>
          {parts.map((part, at) => (typeof part === "string" ? <Text key={at} style={status === "inProgress" ? { color: color.liveText } : undefined}>{part}</Text> : <Text key={at} style={s.object}>{part.title}</Text>))}
        </Text>
      </>
    );
  }
  // The desktop's tooltip: the phone has no hover, so why it didn't go shows under the line.
  const reason = why ? <Text style={[s.small, { paddingLeft: space(6) }]}>{why}</Text> : null;
  if (!item.text) return <View><Line>{head}</Line>{reason}</View>;
  return (
    <View>
      <Opening keep={item.id} label={item.text.split("\n", 1)[0]!} detail={<Markdown text={item.text} keep={item.id} style={{ ...text.sm, color: color.rowForeground }} />}>
        {head}
      </Opening>
      {reason}
    </View>
  );
}

const st = StyleSheet.create({
  // A made image's place: 400 wide at most, square, as the desktop's max-w-100.
  picture: { width: "100%", maxWidth: space(100), aspectRatio: 1, borderRadius: radius.image, backgroundColor: color.fill },
  card: { marginTop: space(5), paddingBottom: space(2), borderRadius: radius.overlay, backgroundColor: color.card, borderWidth: 1, borderColor: color.divider, overflow: "hidden" },
  head: { gap: space(3), paddingHorizontal: space(4), paddingTop: space(6), paddingBottom: space(4) },
  facts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) },
  // settings-rows: a hairline under each but the last.
  rule: { height: 1, marginHorizontal: space(4), backgroundColor: color.divider },
  part: { flexDirection: "row", alignItems: "flex-start", gap: space(3), paddingHorizontal: space(4), paddingVertical: space(2.5) },
  mark: { marginTop: space(0.5) },
  more: { gap: space(3), paddingLeft: space(11), paddingRight: space(4), paddingBottom: space(3) },
  flush: { paddingBottom: space(2) },
  nested: { marginHorizontal: space(4), marginTop: space(1), borderRadius: radius.row, borderWidth: 1, borderColor: color.divider },
  then: { gap: space(2), borderRadius: radius.row, backgroundColor: color.fillSubtle, padding: space(3) },
  badge: { color: color.warning },
  grow: { flex: 1 },
  mockupCard: { marginTop: space(3), padding: space(3), gap: space(3), borderRadius: radius.surface, backgroundColor: color.fillSubtle, borderWidth: 1, borderColor: color.divider },
  mockupHead: { flexDirection: "row", alignItems: "center", gap: space(2) },
  mockupGrid: { gap: space(3) },
  mockupOpt: { gap: space(1.5), padding: space(2.5), borderRadius: radius.control, backgroundColor: color.background, borderWidth: 1, borderColor: color.divider },
  mockupThumb: { width: "100%", aspectRatio: 16 / 10, borderRadius: radius.control, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: color.fillSubtle },
  mockupImg: { width: "100%", height: "100%" },
  mockupActs: { flexDirection: "row", alignItems: "center", gap: space(2), paddingTop: space(1) },
});
