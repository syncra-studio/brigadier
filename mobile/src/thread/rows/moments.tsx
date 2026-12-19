// Sessions started and forked, images, mockups, Overnight and messages to other sessions, after the desktop's
// components/thread/{started,forked-from,image}.tsx, session/{side,fork}.tsx, mockup/{live,row}.tsx,
// sessions/overnight-row.tsx and peers/{live,rows}.tsx.
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { openLink } from "../../browser/links";
import { answerWith, openCards } from "../../cards/kept";
import { buildOptionMessage, type Mockup, type MockupOption, mockupTarget, optionCount, optionPicture } from "../../../../app/shared/mockup";
import { exchangeWords, HOPS_STOPPED, peerExchange, peerOf, type PeerRef, RATE_STOPPED, sessionSendWords, UNSURE } from "../../../../app/shared/peers";
import { plainText } from "../../../../app/shared/draft";
import { changeWords, type Item, leftWords, MORNING_WORDS, morningTally } from "../../../../app/shared/thread";
import { duration, FORKED_FROM, forkedAfter, forkedSource, hhmm, IMAGE_WORDS, STARTED_STATUS, startedStatus, startedWords, startError, startFailed, tooBigToCopy } from "../../../../app/shared/words";
import { lists } from "../../mac/mac";
import { useThreadSession } from "../session-context";
import { AnswerRefs } from "../Refs";
import { sheet } from "../../sheets/open";
import { CopyButton, DialogButton } from "../../Button";
import { forMac, newId, wordsInto } from "../../compose/state";
import { color, fontWeight, radius, space, text } from "../../theme";
import { ThreadImage } from "../Image";
import { Markdown } from "../Markdown";
import { BranchAlt, Chat, Check, Clock, Grid, ImageSquare, Moon, Shuffle, Sun } from "../../../../app/ui/src/icons";
import { AssistantMessage } from "./message";
import { Divider, ErrorLine, Glyph, Line, Live, Opening, RowIcon, s, Toggle, useKept, useOpenSession } from "./parts";

const rowsNow = () => lists.get().rows;
const useRows = () => useSyncExternalStore(lists.subscribe, rowsNow);

/**
 * A session this one's message started [D204, D206]: "Starting a new session", then "Started a new session from
 * main · Add a retry · Working · Open", or "Couldn’t start the session · …" with Put back, which gives the message
 * back to the composer. A start with no result isn't asked again from here: that command is signed on the phone.
 */
export function StartedLine({ item }: { item: Extract<Item, { kind: "started" }> }) {
  const row = useRows().find((each) => each.id === item.session);
  const { id } = useThreadSession();
  const open = useOpenSession();
  if (item.state === "failed") {
    return (
      <View style={s.wrap}>
        <ErrorLine error={startFailed(item.title ?? "", startError(item))} />
        {id && item.text ? <DialogButton title="Put back" variant="link-blue" size="inline" onPress={() => wordsInto.set({ id, put: item.text! })} /> : null}
      </View>
    );
  }
  const title = row?.title || item.title || "";
  const words = startedWords(item.state === "starting", item.base);
  // A deleted session shows no status [D204].
  const status = item.state === "started" && row ? startedStatus(row) : undefined;
  // A no-break space before each dot, so a wrapped line never starts at one.
  const line = title ? `${words} · ${title}` : words;
  if (item.state === "starting") return <Divider live>{line}</Divider>;
  return (
    <Divider after={status ? <DialogButton title="Open" variant="link-blue" size="inline" onPress={() => open(item.session, title)} /> : undefined}>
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
  const open = useOpenSession();
  return (
    <View>
      <Line>
        <View style={s.glyph}><RowIcon icon={BranchAlt} /></View>
        <Text style={[s.row, s.shrink]} numberOfLines={1}>
          {FORKED_FROM} {source ? <Text accessibilityRole="link" style={{ color: color.foreground }} onPress={() => open(source.id, source.title)}>{source.title}</Text> : forkedSource(item.where === null)}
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
  // At its own shape once loaded, as the desktop's: 400 wide for a square or tall one, 480 wide, the column twice as wide.
  return <ThreadImage attachment={item.attachment} label={item.prompt ?? "Image"} fit whole style={st.picture} />;
}


function attachmentId(url: string | null | undefined): string | null {
  if (!url) return null;
  const parts = (url.split("?")[0] ?? "").split("/").filter(Boolean);
  return parts[0] === "attachment" && parts[2] ? parts[2] : null;
}

/**
 * Build's message: the answer to the question card open as it's tapped, with what's already picked on it. With none, or
 * that card closed meanwhile, a message that answers nothing else waiting, a later question or a plan, as the desktop's.
 */
export function sendBuild(owner: string, mockup: Mockup, option: MockupOption): void {
  const { run, sends } = forMac();
  const message = buildOptionMessage(mockup, option);
  const plain = () => {
    const cid = newId();
    const op = ["mockup", owner, "send", message, "--cid", cid, "--no-answer"];
    void sends.go(run, owner, { cid, kind: "send", op, draft: { parts: [message], attachmentIds: [] }, at: Date.now(), peer: true }, null);
  };
  const request = openCards.get(owner)?.question.id;
  if (!request || !answerWith(owner, message, plain, request)) plain();
}

export function MockupRow({ item }: { item: Extract<Item, { kind: "mockup" }> }) {
  const owner = useThreadSession().id;
  const openMockup = (target: string) => owner && sheet.set({ id: owner, kind: "mockup", target });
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
  const build = (key: string) => {
    const opt = mockup.items.find((each) => each.key === key);
    if (owner && opt) sendBuild(owner, mockup, opt);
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
    </View>
  );
}

type Overnight = Extract<Item, { kind: "overnight" }>;
type Report = Extract<Overnight, { moment: "report" }>;

/** Overnight's moments in the thread: its start, and the morning's report. */
export function OvernightRow({ item }: { item: Overnight }) {
  return item.moment === "started" ? <Divider icon={Moon}>Overnight since {hhmm(item.at)}</Divider> : <Morning item={item} />;
}

/** A part done, or a choice made, in the list the morning's last line opens. */
const Part = ({ mark, title, children }: { mark: ReactNode; title: string; children: ReactNode }) => (
  <View style={st.part}>
    <View style={st.mark}>{mark}</View>
    <View style={st.about}>
      <Text style={[text.label, { color: color.foreground }]}>{title}</Text>
      {children}
    </View>
  </View>
);

const Quiet = ({ children }: { children: string }) => <Text style={[text.label, { color: color.mutedForeground }]}>{children}</Text>;

/** What the open session's composer holds, for what the morning has put there; and putting words in or taking them out. */
function useComposerWords() {
  const { id } = useThreadSession();
  const { drafts } = forMac();
  const draft = useSyncExternalStore(drafts.onDraft, () => (id ? drafts.draftOf(id) : undefined));
  const typed = draft ? plainText(draft.parts) : "";
  const holds = (words: string) => typed.includes(words);
  return { holds, flip: (words: string) => id && wordsInto.set(holds(words) ? { id, take: words } : { id, put: words }) };
}

/** The thread's Changes on the night `item` reports. */
const reviewNight = (id: string, item: Report) => {
  if (id) sheet.set({ id, kind: "changes", scope: `night:${item.at - item.ms}-${item.at}` });
};

/**
 * The morning, as any answer: does it work, with what was seen; what is left; Try it and Review changes; and one line
 * opening to the parts done and the choices made, each of which can be changed.
 */
function Morning({ item }: { item: Report }) {
  const [open, setOpen] = useKept(`${item.id}:more`);
  // What's changed is what the composer holds now: edited, sent or cleared, it's no longer.
  const { holds, flip } = useComposerWords();
  const { id } = useThreadSession();
  const left = leftWords(item);
  const tally = morningTally(item);
  const seen = item.pictures ?? [];
  const pictures = seen.map(({ attachment, caption }) => ({ attachment, label: caption }));
  return (
    <View style={{ gap: space(3) }}>
      <Divider icon={Sun}>{item.back === false ? "Ended" : "Back"} at {hhmm(item.at)}, after {duration(item.ms)}</Divider>
      <AssistantMessage item={{ id: item.id, turnId: item.turnId, text: item.summary }} final={false} />
      {seen.length > 0 && (
        <View style={st.seen}>
          {seen.slice(0, 3).map((each, at) => (
            <View key={each.attachment} style={st.about}>
              <ThreadImage {...pictures[at]!} set={pictures} whole={each.height > each.width} style={st.shot} />
              <Text style={[text.xs, { color: color.mutedForeground }]} numberOfLines={2}>{each.caption}</Text>
            </View>
          ))}
        </View>
      )}
      {left ? <AssistantMessage item={{ id: `${item.id}:left`, turnId: item.turnId, text: left }} final={false} /> : null}
      <View style={st.acts}>
        {item.url ? <DialogButton title={MORNING_WORDS.tryIt} size="sm" onPress={() => openLink(item.url!)} /> : null}
        <DialogButton title={MORNING_WORDS.review} variant="soft" size="sm" onPress={() => reviewNight(id, item)} />
        {tally ? (
          <Toggle open={open} label={tally} onPress={() => setOpen(!open)}>
            <Text style={s.small}>{tally}</Text>
          </Toggle>
        ) : null}
      </View>
      {open &&
        item.done.map((each, at) => (
          <Part key={`done:${at}`} mark={<RowIcon icon={Check} size={17} tint={color.success} />} title={each.title}>
            <Quiet>{each.proof}</Quiet>
          </Part>
        ))}
      {open &&
        item.decided.map((each, at) => {
          const words = changeWords(each);
          return (
            <Part key={`decided:${at}`} mark={<RowIcon icon={Shuffle} size={17} />} title={each.title}>
              <Quiet>{each.why}</Quiet>
              {each.other ? (
                <>
                  <Quiet>{`${MORNING_WORDS.instead} ${each.other}`}</Quiet>
                  <View style={{ alignItems: "flex-start" }}>
                    <DialogButton title={holds(words) ? MORNING_WORDS.keep : MORNING_WORDS.change} variant="link-blue" size="inline" onPress={() => flip(words)} />
                  </View>
                </>
              ) : null}
            </Part>
          );
        })}
    </View>
  );
}

type Peer = Extract<Item, { kind: "peer" }>;

/** A message a chain's 9th hop or the rate limit held [D2034]: only the user lets it through, Send anyway. */
function HopStop({ item }: { item: Peer }) {
  const owner = useThreadSession().id;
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

/** A session a row names, as the desktop's PeerLink: a tap opens it; a deleted one is only its name. */
function PeerName({ peer, open }: { peer: PeerRef; open: (id: string, title: string) => void }) {
  if (peer.gone) return <Text style={s.object}>{peer.title}</Text>;
  return <Text accessibilityRole="link" accessibilityHint={`Opens ${peer.title}`} style={s.object} onPress={() => open(peer.session, peer.title)}>{peer.title}</Text>;
}

/**
 * A message this session's agent sent another [D2034, D3014]: "Messaged Docs: …", or with a wait "Sent message to
 * Docs, waited for its reply", opening to the whole message with Copy; one the hop or rate limit held, with Send
 * anyway. Each session it names opens on a tap.
 */
export function PeerRow({ item }: { item: Peer }) {
  const to = peerOf(item.to, useRows());
  const open = useOpenSession();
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
          <PeerName peer={to} open={open} />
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
          {parts.map((part, at) => (typeof part === "string" ? <Text key={at} style={status === "inProgress" ? { color: color.liveText } : undefined}>{part}</Text> : <PeerName key={at} peer={part} open={open} />))}
        </Text>
      </>
    );
  }
  // The desktop's tooltip: the phone has no hover, so why it didn't go shows under the line.
  const reason = why ? <Text style={[s.small, { paddingLeft: space(6) }]}>{why}</Text> : null;
  if (!item.text) return <View><Line>{head}</Line>{reason}</View>;
  return (
    <View>
      <Opening
        keep={item.id}
        label={item.text.split("\n", 1)[0]!}
        detail={
          <View style={{ gap: space(1) }}>
            <AnswerRefs text={item.text} done>
              <Markdown text={item.text} keep={item.id} style={{ ...text.sm, color: color.rowForeground }} />
            </AnswerRefs>
            <View style={{ alignItems: "flex-start" }}>
              <CopyButton text={item.text} copied="Message copied" size="xs" tint={color.mutedForeground} />
            </View>
          </View>
        }
      >
        {head}
      </Opening>
      {reason}
    </View>
  );
}

const st = StyleSheet.create({
  // A made image's place: 400 wide at most, square, as the desktop's max-w-100.
  picture: { width: "100%", maxWidth: space(100), aspectRatio: 1, borderRadius: radius.image, backgroundColor: color.fill },
  // What the night's agent saw, three side by side at most, each over its line.
  seen: { flexDirection: "row", gap: space(2) },
  shot: { width: "100%", aspectRatio: 16 / 10, borderRadius: radius.row, borderWidth: 1, borderColor: color.divider, backgroundColor: color.background },
  acts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) },
  part: { flexDirection: "row", alignItems: "flex-start", gap: space(3) },
  mark: { marginTop: space(0.5) },
  about: { flex: 1, gap: space(1) },
  mockupCard: { marginTop: space(3), padding: space(3), gap: space(3), borderRadius: radius.surface, backgroundColor: color.fillSubtle, borderWidth: 1, borderColor: color.divider },
  mockupHead: { flexDirection: "row", alignItems: "center", gap: space(2) },
  mockupGrid: { gap: space(3) },
  mockupOpt: { gap: space(1.5), padding: space(2.5), borderRadius: radius.control, backgroundColor: color.background, borderWidth: 1, borderColor: color.divider },
  mockupThumb: { width: "100%", aspectRatio: 16 / 10, borderRadius: radius.control, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: color.fillSubtle },
  mockupImg: { width: "100%", height: "100%" },
  mockupActs: { flexDirection: "row", alignItems: "center", gap: space(2), paddingTop: space(1) },
});
