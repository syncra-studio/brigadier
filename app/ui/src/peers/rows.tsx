import { createContext, type FC, type ReactNode, useContext } from "react";

import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { ROW } from "../components/thread/activity-row";
import { Chat, Clock } from "../icons";
import { Markdown } from "../thread/markdown";
import { AnswerRefs } from "../thread/refs";
import { OpeningLine } from "../workers/sentence";
import { type Exchange, exchangeWords, type PeerRef, SEND_ANYWAY, type SessionSendState, sessionSendWords, UNKNOWN_SESSION, type WordPart } from "./words";

/*
 * The sender's rows of its messages to other sessions and its waits for their replies, as the old app's PeerRow and
 * PeerLink [D3014]: one line each, "Sending message to Docs", then "Waiting for Docs to reply", then "Sent message to
 * Docs, waited for its reply". Each name opens that session at the message. Plus a stopped message's row [D2034].
 */

/** Opens a session, at a message once it has it. */
export const PeerOpen = createContext<(session: string, message?: string) => void>(() => {});

/** A session a row names: a button that opens it. */
const PeerLink: FC<{ peer: PeerRef }> = ({ peer }) => {
  const open = useContext(PeerOpen);
  return (
    <button
      type="button"
      data-slot="peer-link"
      title={`Open ${peer.title}`}
      onClick={(event) => {
        event.stopPropagation();
        open(peer.session, peer.message);
      }}
      className="max-w-full cursor-pointer truncate rounded-control align-bottom text-row-object hover:text-foreground focus-visible:text-foreground focus-visible:focus-ring"
    >
      {peer.title}
    </button>
  );
};

/** A row's words, each session it names a link to it. */
const PeerWords: FC<{ parts: readonly WordPart[]; running: boolean }> = ({ parts, running }) => (
  <span data-slot="peer-words" className="min-w-0 truncate">
    {parts.map((part, index) =>
      typeof part === "string" ? (
        <span key={index} className={cx(running && "shimmer")}>
          {part}
        </span>
      ) : part.gone ? (
        <span key={index} className="text-row-object">
          {part.title}
        </span>
      ) : (
        <PeerLink key={index} peer={part} />
      ),
    )}
  </span>
);

/** A sent message's row, opening to the whole of it; with none (or no `keep`), only its line. */
const SentLine: FC<{ keep?: string; text?: string; state?: string; title?: string; children: ReactNode }> = ({ keep, text, state, title, children }) => (
  <div data-slot="orchestrator-step" data-kind="message" data-state={state} title={title}>
    {keep && text ? (
      <OpeningLine keep={keep} detail={<div data-slot="sent-message" className="select-text"><AnswerRefs text={text} done><Markdown text={text} keep={`${keep}:text`} /></AnswerRefs></div>}>
        {children}
      </OpeningLine>
    ) : (
      <div className={ROW}>{children}</div>
    )}
  </div>
);

/** One row of messages and waits: a clock while it waits, why a message didn't go in its tooltip. */
export const PeerSentRow: FC<{ keep?: string; text?: string; exchange: Exchange }> = ({ keep, text, exchange }) => {
  const { parts, status, waiting } = exchangeWords(exchange);
  const Icon = waiting ? Clock : Chat;
  const reasons = exchange.sends.flatMap((send) => (send.state.type === "refused" || send.state.type === "dropped" ? [send.state.reason] : []));
  return (
    <SentLine keep={keep} text={text} title={reasons.length > 0 ? reasons.join("\n") : undefined}>
      <Icon aria-hidden className="size-4 shrink-0" />
      <PeerWords parts={parts} running={status === "inProgress"} />
    </SentLine>
  );
};

/**
 * The thread's own `brigadier send` to another session: "Messaging Docs" while it runs, then "Messaged Docs: Can you
 * check the schema?", the message a step fainter and cut to the line, opening to the whole of it.
 */
export const SessionSentRow: FC<{ keep?: string; to: PeerRef | null; state: SessionSendState; text?: string; refused?: string }> = ({ keep, to, state, text, refused }) => (
  <SentLine keep={keep} text={text} state={state} title={refused}>
    <Chat aria-hidden className="size-4 shrink-0" />
    <span data-slot="peer-words" className="flex min-w-0 items-baseline overflow-hidden whitespace-pre">
      <span className={cx("shrink-0", state === "sending" && "shimmer")}>{sessionSendWords(state)}</span>
      <span className="shrink-0">
        {to && !to.gone ? <PeerLink peer={to} /> : <span className="text-row-object">{to?.title ?? UNKNOWN_SESSION}</span>}
        {state === "sent" && text ? ": " : null}
      </span>
      {state === "sent" && text ? <span data-slot="peer-sent-text" className="min-w-0 flex-1 truncate text-row-object">{text.split("\n", 1)[0]}</span> : null}
    </span>
  </SentLine>
);

/**
 * A message the hop or rate limit held, and only the user lets through [D2034]: "Stopped message to Docs: Can you… ·
 * 20 messages a minute · Send anyway". Only the name and the message are cut; the rest takes a second line if it must.
 */
export const HopStopRow: FC<{ keep: string; to: PeerRef; text: string; why: string; onSend: () => void; busy?: boolean; error?: string }> = ({ keep, to, text, why, onSend, busy = false, error }) => (
  <div>
    <SentLine keep={keep} text={text} state="stopped">
      <Chat aria-hidden className="mt-0.5 size-4 shrink-0 self-start" />
      <span className="flex min-w-0 flex-wrap items-baseline whitespace-pre">
        <span data-slot="peer-words" className="flex max-w-fit min-w-0 grow basis-80 items-baseline">
          <span className="shrink-0">{sessionSendWords("stopped")}</span>
          <span className="flex max-w-2/5 min-w-0">{to.gone ? <span className="truncate text-row-object">{to.title}</span> : <PeerLink peer={to} />}</span>
          <span className="shrink-0">: </span>
          <span data-slot="peer-sent-text" className="min-w-12 flex-1 truncate text-row-object">{text.trimStart().split("\n", 1)[0]}</span>
          <span aria-hidden className="shrink-0 text-row-object"> · </span>
        </span>
        <span className="shrink-0">
          {why}
          <span aria-hidden className="text-row-object"> · </span>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onSend();
            }}
            disabled={busy}
            className="cursor-pointer rounded-control text-strip-foreground hover:text-foreground focus-visible:focus-ring disabled:cursor-default disabled:opacity-50"
          >
            {SEND_ANYWAY}
          </button>
        </span>
      </span>
    </SentLine>
    <ErrorLine error={error} />
  </div>
);
