import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { openLink } from "../browser/links";
import { Button } from "../components/button";
import { ComposerRail } from "../components/composer/rail";
import { Skeleton } from "../components/skeleton";
import { ask, useOnline, useRow } from "../daemon";
import { Branch, CheckCircle, ChevronRight, PullRequestOpen } from "../icons";
import { run as daemonRun, store } from "../onboarding/api";
import { openPrDialog } from "../panel/create-pr";
import { hasAnsweredCards, SessionApprovals, SessionQuestions, useDecisions, withAnswers } from "../session/decisions";
import type { SessionRow } from "../sidebar/words";
import type { Session } from "../thread/item";
import type { Source } from "../thread/thread";
import { runTime, SCHEDULE_WORDS as W, storyOf, timeWords, tookLong } from "../../../shared/scheduled";
import { MenuArea, MenuButton, ScheduleItems } from "./menus";
import { openRun } from "./route";
import { Badge, type Brief, type Ran, useHeld } from "./state";
import { useChats } from "./tree";

/* The brief's cards: a schedule while it has news. */

type Props = { brief: Brief; ran: Ran; now: number };

const today = (at: number, now: number) => new Date(at).toDateString() === new Date(now).toDateString();

/** Whose run it is, when it ran and how long it took. */
const By = ({ brief: { name, project }, ran: { run, at }, now }: Props) => (
  <p className="flex min-w-0 items-center gap-2 text-label text-muted-foreground">
    <Badge project={project} />
    <span className="truncate text-foreground">{name}</span>
    <span className="shrink-0 tabular-nums">
      {today(at, now) ? timeWords(at) : runTime(at, now)}
      {run.took !== undefined && `, ${tookLong(run.took)}`}
    </span>
  </p>
);

/** One run's block. All of it opens its chat; its arrow, in the page's edge, unfolds the others. */
function Block({ brief, ran, now, title, rest, foot, arrow }: Props & { title: string; rest: string; foot?: ReactNode; arrow: ReactNode }) {
  return (
    <MenuArea
      items={<ScheduleItems brief={brief} />}
      render={<article onClick={() => ran.row && openRun(ran.row.id)} className="relative -mx-6 flex cursor-pointer flex-col gap-2 rounded-composer px-6 py-6 hover:bg-fill-faint has-data-popup-open:bg-fill-faint" />}
    >
      <div className="flex h-5 items-center gap-2">
        {arrow}
        <By brief={brief} ran={ran} now={now} />
        <span className="ms-auto flex shrink-0 items-center gap-1 text-faint-foreground">
          <MenuButton name={brief.name}>
            <ScheduleItems brief={brief} />
          </MenuButton>
          <ChevronRight className="size-icon-md" />
        </span>
      </div>
      <h2 className="text-xl font-semibold tracking-tight text-balance wrap-anywhere">
        <button type="button" className="cursor-pointer rounded-control text-start focus-visible:focus-ring">
          {title}
        </button>
      </h2>
      {rest && <p className="line-clamp-4 max-w-reading text-base wrap-anywhere text-muted-foreground">{rest}</p>}
      {foot}
    </MenuArea>
  );
}

/** A card's other chats, its line under the arrow. */
const Under = ({ tree }: { tree: ReactNode }) => tree && <div className="-ms-8 mb-4">{tree}</div>;
const IN_BLOCK = "-ms-6 -me-1.5";

/** What a run that ended says, and what it left to merge. */
export function Story(props: Props) {
  const { run, said } = props.ran;
  const { title, rest } = run.said ? storyOf(run.said) : { title: said, rest: "" };
  const chats = useChats(props.brief, props.now);
  return (
    <>
      <Block {...props} title={title || props.brief.name} rest={rest} foot={<Foot brief={props.brief} row={props.ran.row} />} arrow={chats?.arrow(IN_BLOCK)} />
      <Under tree={chats?.tree} />
    </>
  );
}

/** Its pull request, or the work no pull request has yet. */
function Foot({ brief: { each, project }, row }: { brief: Brief; row: SessionRow | undefined }) {
  const files = useHeld(each)?.find((one) => one.chat === row?.id)?.unmerged?.files;
  const kept = useRow(row?.id)?.prs;
  if (!row) return null;
  const prs = kept?.prs ?? [];
  const open = prs.find((pr) => pr.state === "open" && pr.url);
  const line = open ? (
    <button type="button" onClick={(event) => (event.stopPropagation(), openLink(open.url!, { session: row.id, inApp: true }))} className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-control text-link hover:underline focus-visible:focus-ring">
      <PullRequestOpen className="size-icon-md shrink-0" />
      <span className="truncate">
        #{open.number} {open.title}
      </span>
    </button>
  ) : files ? (
    <>
      <Button size="sm" variant="outline" onClick={(event) => (event.stopPropagation(), openPrDialog({ kind: "create", owner: row.id, repo: project || null, branch: kept?.branch ?? null, changed: true }))}>
        <Branch />
        Create pull request
      </Button>
      <span className="text-muted-foreground">
        {files} {files === 1 ? "file" : "files"}, not merged yet
      </span>
    </>
  ) : prs.some((pr) => pr.state === "merged") ? (
    <span className="flex h-7 items-center gap-2">
      <CheckCircle className="size-icon-md text-success" />
      Merged
    </span>
  ) : null;
  return line && <div className="mt-2 flex min-w-0 items-center gap-3 text-label">{line}</div>;
}

/** What a run waits on, its chat's own card, answered right here; its words where it has none to draw. */
export function Asked(props: Props) {
  const { brief, ran } = props;
  const row = ran.row!;
  const online = useOnline();
  // One thread is followed at a time, the open run's: this only reads its chat, again as its row moves.
  const kept = useMemo(() => store<Session | null>(null), []);
  const source = useMemo(() => withAnswers({ subscribe: kept.subscribe, get: kept.get } as Source), [kept]);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!online) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    ask({ op: "peek", session: row.id }, (reply) => {
      if (gone) return;
      if (reply.ok) kept.set(reply.session);
      else timer = setTimeout(() => setRetry((count) => count + 1), 2000);
    });
    return () => ((gone = true), clearTimeout(timer));
  }, [row.id, row.updated, online, retry]);
  const read = useSyncExternalStore(source.subscribe, source.get) !== null;
  const waiting = useDecisions(row.id, source);
  const open = useRef(null);
  const chats = useChats(brief, props.now);
  const under = <Under tree={chats?.tree} />;
  const since = `${brief.name}, waiting since ${timeWords(row.updated ?? ran.at)}`;
  const chat = (
    <Button size="xs" variant="ghost" className="-mt-0.5 shrink-0 text-muted-foreground" onClick={() => openRun(row.id)}>
      {W.openChat}
    </Button>
  );
  if (!read) return <Skeleton aria-label={since} className="mb-4 h-40 w-full rounded-composer" />;
  if (waiting.approvals.length)
    return (
      <>
        <div className="relative mb-4 flex flex-col gap-2">
          {chats?.arrow("absolute top-0 -start-6")}
          <div className="flex items-center justify-between gap-3 text-label text-muted-foreground">
            <span className="truncate">{since}</span>
            {chat}
          </div>
          <SessionApprovals id={row.id} run={daemonRun} waiting={waiting} onEsc={() => false} />
        </div>
        {under}
      </>
    );
  if (waiting.questions.length)
    return (
      <>
        <div className="relative -mx-rail-inset mb-4">
          {chats?.arrow("absolute top-4 -start-2.75")}
          <ComposerRail>
            <SessionQuestions id={row.id} run={daemonRun} waiting={waiting} open={open} images={false} title={since} actions={chat} />
          </ComposerRail>
        </div>
        {under}
      </>
    );
  const answered = hasAnsweredCards(row.id);
  return (
    <>
      <Block {...props} title={answered ? "Working with your answer" : ran.said} rest={answered ? "" : `Waiting since ${timeWords(row.updated ?? ran.at)}.`} arrow={chats?.arrow(IN_BLOCK)} />
      {under}
    </>
  );
}
