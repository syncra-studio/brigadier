// Sessions started and forked, images, Overnight and messages to other sessions, after the desktop's
// components/thread/{started,forked-from,image}.tsx, session/{side,fork}.tsx,
// sessions/overnight-row.tsx and peers/{live,rows}.tsx.
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";
import { openLink } from "../../browser/links";
import { exchangeWords, peerExchange, peerOf, type PeerRef, SEND_ANYWAY, sessionSendWords, stoppedWhy, UNSURE } from "../../../../app/shared/peers";
import { plainText } from "../../../../app/shared/draft";
import { changeWords, type Item, leftWords, MORNING_WORDS, morningTally } from "../../../../app/shared/thread";
import { PICTURE_HIGH } from "../../../../app/shared/markdown";
import { duration, FORKED_FROM, forkedAfter, forkedSource, hhmm, IMAGE_WORDS, STARTED_STATUS, startedStatus, startedWords, startError, startFailed, tooBigToCopy } from "../../../../app/shared/words";
import { lists } from "../../mac/mac";
import { useThreadSession } from "../session-context";
import { AnswerRefs } from "../Refs";
import { sheet } from "../../sheets/open";
import { CopyButton, DialogButton } from "../../Button";
import { forMac, wordsInto } from "../../compose/state";
import { color, fontWeight, radius, space, text } from "../../theme";
import { ThreadImage } from "../Image";
import { Markdown } from "../Markdown";
import { PictureGrid } from "../PictureGrid";
import { BranchAlt, Chat, Check, Clock, Moon, Shuffle, Sun } from "../../../../app/ui/src/icons";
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

/** The quiet line where a fork starts: "Forked from ‹source› · works in a new worktree"; a deleted source reads "a chat that was deleted" [D48]. */
export function ForkedLine({ item }: { item: Extract<Item, { kind: "forked" }> }) {
  const { rows, ready } = useSyncExternalStore(lists.subscribe, lists.get);
  const source = rows.find((each) => each.id === item.source);
  const open = useOpenSession();
  return (
    <View>
      <Line>
        <View style={s.glyph}><RowIcon icon={BranchAlt} /></View>
        <Text style={[s.row, s.shrink]} numberOfLines={1}>
          {FORKED_FROM} {source ? <Text accessibilityRole="link" style={{ color: color.foreground }} onPress={() => open(source.id, source.title)}>{source.title}</Text> : forkedSource(ready)}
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

/** Every picture a turn made, in one place: one alone large, several as the grid. */
export function Pictures({ pictures }: { pictures: readonly Extract<Item, { kind: "image" }>[] }) {
  if (pictures.length === 1) return <ImageRow item={pictures[0]!} />;
  return (
    <PictureGrid
      pictures={pictures.map(({ progress, attachment, name, prompt }) => (progress === "done" && attachment && name ? { attachment, label: prompt ?? "Image" } : null))}
      other={(at) => {
        const { progress, error } = pictures[at]!;
        if (progress === "running" || progress === "pending") return <Live style={text.xs}>{IMAGE_WORDS.making}</Live>;
        const failed = progress === "failed";
        return <Text style={[text.xs, { textAlign: "center", color: failed ? color.destructive : color.mutedForeground }]}>{!failed ? IMAGE_WORDS.missing : error === "usageLimitExceeded" ? IMAGE_WORDS.limit : IMAGE_WORDS.failed}</Text>;
      }}
    />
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

/** Under a message the hop or rate limit held [D2034]: why, and Send anyway, as only the user lets it through. */
function HopStop({ item }: { item: Peer }) {
  const owner = useThreadSession().id;
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const send = () => {
    if (!owner) return;
    setState({ busy: true });
    void forMac().run(["peers", owner, "send", item.mid]).then((reply) => setState(reply.ok ? { busy: true } : { busy: false, error: String(reply.message ?? reply.error) }));
  };
  return (
    <View style={{ paddingLeft: space(7) }}>
      <View style={s.wrap}>
        <Text style={s.small}>{stoppedWhy(item.why)}</Text>
        <DialogButton title={SEND_ANYWAY} variant="link-blue" size="inline" disabled={state.busy || !owner} onPress={send} />
      </View>
      <ErrorLine error={state.error} />
    </View>
  );
}

/** A session a row names, as the desktop's PeerLink: a tap opens it; a deleted one is only its name. */
function PeerName({ peer, open }: { peer: PeerRef; open: (id: string, title: string) => void }) {
  if (peer.gone) return <Text style={s.object}>{peer.title}</Text>;
  return <Text accessibilityRole="link" style={s.object} onPress={() => open(peer.session, peer.title)}>{peer.title}</Text>;
}

/**
 * A message this session's agent sent another [D2034, D3014]: "Messaged Docs: …", or with a wait "Sent message to
 * Docs, waited for its reply", opening to the whole message with Copy; one the hop or rate limit held, with Send
 * anyway. Each session it names opens on a tap.
 */
export function PeerRow({ item }: { item: Peer }) {
  const to = peerOf(item.to, useRows());
  const open = useOpenSession();
  const stopped = item.state === "stopped";
  let head: ReactNode;
  let why: string | undefined;
  if (!item.wait || item.state === "refused" || stopped) {
    const state = item.state === "dropped" ? "refused" : item.state;
    why = stopped ? undefined : (item.why ?? (state === "uncertain" ? UNSURE : undefined));
    const sent = (state === "sent" || stopped) && item.text;
    head = (
      <>
        <Glyph><RowIcon icon={Chat} /></Glyph>
        <Text style={[s.row, s.shrink]} numberOfLines={stopped ? 2 : 1}>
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
  const reason = stopped ? <HopStop item={item} /> : why ? <Text style={[s.small, { paddingLeft: space(6) }]}>{why}</Text> : null;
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
  picture: { width: "100%", maxWidth: PICTURE_HIGH, aspectRatio: 1, borderRadius: radius.image, backgroundColor: color.fill },
  // What the night's agent saw, three side by side at most, each over its line.
  seen: { flexDirection: "row", gap: space(2) },
  shot: { width: "100%", aspectRatio: 16 / 10, borderRadius: radius.row, borderWidth: 1, borderColor: color.divider, backgroundColor: color.background },
  acts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) },
  part: { flexDirection: "row", alignItems: "flex-start", gap: space(3) },
  mark: { marginTop: space(0.5) },
  about: { flex: 1, gap: space(1) },
});
