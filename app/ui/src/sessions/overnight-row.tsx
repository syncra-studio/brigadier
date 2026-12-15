import { type ReactNode, useContext, useSyncExternalStore } from "react";

import { SessionOfThread } from "../accounts/limit";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { cx } from "../components/cx";
import { SettingsCard } from "../components/settings-card";
import { ThreadLine } from "../components/thread/line";
import { Check, ChevronRightAlt, Compare, Moon, Shuffle, Sun, XCircleFilled } from "../icons";
import { openMorning } from "../overnight/route";
import { BlockersList, HeroShot, InvariantRow, ReviewTally, TryFirstList, VerdictBadge } from "../overnight/receipt-parts";
import { openReview } from "../panel/open";
import { draftOf, onDraft } from "../session/draft";
import { putBack } from "../session/side";
import type { Item } from "../thread/item";
import { useKept } from "../thread/kept";
import { Markdown } from "../thread/markdown";
import { AnswerRefs } from "../thread/refs";
import { duration, hhmm } from "../thread/words";
import { plainText } from "../../../shared/draft";
import { RECEIPT_WORDS } from "../../../shared/overnight";
import { changeWords, MORNING_WORDS, morningOutcome, nextWords } from "../../../shared/thread";

type OvernightItem = Extract<Item, { kind: "overnight" }>;
type Report = Extract<OvernightItem, { moment: "report" }>;

const MARK = "mt-0.5 size-icon-md shrink-0";

/**
 * A part of the card in one line: its mark, its title cut to one line, opening to the whole title and its proof.
 * `end` is a few words after the title, never a sentence; `flush` leaves the opened part its own padding.
 */
function Row({ keep, mark, title, end, flush, children }: { keep: string; mark?: ReactNode; title: ReactNode; end?: ReactNode; flush?: boolean; children: ReactNode }) {
  const [open, setOpen] = useKept(keep);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-start gap-3 px-4 py-2.5 text-start hover:bg-fill-subtle focus-visible:focus-ring">
        {mark}
        <span className={cx("min-w-0 flex-1 text-label", open ? "font-medium wrap-anywhere" : "truncate")}>{title}</span>
        {end}
        <ChevronRightAlt className="mt-0.5 size-icon-sm shrink-0 text-muted-foreground chevron-motion group-hover:text-foreground group-aria-expanded:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className={cx("flex min-w-0 flex-col text-label text-muted-foreground wrap-anywhere", flush ? "pb-2" : cx("gap-3 pe-4 pb-3", mark ? "ps-11" : "ps-4"))}>{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A list's heading in the card: its words and count. */
function Heading({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <p className="px-4 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">
      {children} {count !== undefined && <span className="tabular-nums">{count}</span>}
    </p>
  );
}

/** What could be done about a part, labelled, with its button under it. */
function Then({ label, words, children }: { label: string; words: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 rounded-row bg-fill-subtle p-3">
      <p className="text-xs font-medium text-foreground">{label}</p>
      <p>{words}</p>
      {children && <div>{children}</div>}
    </div>
  );
}

/**
 * The morning: the outcome in a sentence, then what isn't done, the night's decisions folded into one row, and what's
 * done, each part one line opening to its proof; a decision opens to what it could be instead and Change to this.
 */
function Morning({ item, session }: { item: Report; session: string | undefined }) {
  // Into the composer, never sent: the user says more or sends it. Taken out, its words leave the composer.
  const put = (words: string) => session && putBack(session, words, true);
  const take = (words: string) => session && putBack(session, "", true, null, { was: words, now: "" });
  // What's asked for and changed is what the composer holds now: edited, sent or cleared, it's no longer.
  const draft = useSyncExternalStore(onDraft, () => (session ? draftOf(session) : undefined));
  const typed = draft ? plainText(draft.parts) : "";
  const holds = (words: string) => typed.includes(words);
  const flip = (words: string) => (holds(words) ? take(words) : put(words));
  const changed = item.decided.filter((each) => holds(changeWords(each))).length;
  return (
    <>
      <ThreadLine icon={Sun}>
        {item.back === false ? "Ended" : "Back"} at {hhmm(item.at)}, after {duration(item.ms)}
      </ThreadLine>
      <SettingsCard split={false} className="mt-5 rounded-overlay pb-2">
        <div className="sunrise flex flex-col gap-3 px-4 pt-6 pb-4">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-display text-2xl">Good morning</p>
              {item.receipt && <VerdictBadge receipt={item.receipt} />}
            </div>
            <p className="text-sm text-timeline-title">{morningOutcome(item.summary)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {session && <Button size="sm" onClick={() => openReview(session, undefined, `night:${item.at - item.ms}-${item.at}`)}>Review changes</Button>}
            {item.url && (
              <Button size="sm" variant="outline" nativeButton={false} render={<a href={item.url} target="_blank" rel="noreferrer" />}>
                Try it
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => openMorning(session)}>
              <Compare /> {RECEIPT_WORDS.compare}
            </Button>
          </div>
          {item.facts.length > 0 && <p className="text-xs text-muted-foreground">{item.facts.join(" · ")}</p>}
        </div>
        {item.receipt && (
          <div className="flex flex-col gap-3 px-4 pt-3">
            {session && <HeroShot session={session} receipt={item.receipt} />}
            <BlockersList receipt={item.receipt} />
            <TryFirstList receipt={item.receipt} />
            <InvariantRow receipt={item.receipt} />
            <ReviewTally receipt={item.receipt} />
          </div>
        )}
        {item.left.length > 0 && (
          <>
            <Heading count={item.left.length}>{MORNING_WORDS.left}</Heading>
            {item.left.map((each, at) => (
              <Row key={at} keep={`${item.id}:left:${at}`} mark={<XCircleFilled className={cx(MARK, "text-warning")} />} title={each.title}>
                <p>{each.why}</p>
                {each.next && (
                  <Then label={MORNING_WORDS.next} words={each.next}>
                    {session && (
                      <Button size="sm" variant={holds(nextWords(each)) ? "ghost" : "soft"} onClick={() => flip(nextWords(each))}>
                        {holds(nextWords(each)) ? (
                          <>
                            <Check /> {MORNING_WORDS.asked}
                          </>
                        ) : (
                          MORNING_WORDS.ask
                        )}
                      </Button>
                    )}
                  </Then>
                )}
              </Row>
            ))}
          </>
        )}
        {item.decided.length > 0 && (
          <>
            <Heading>{MORNING_WORDS.decided}</Heading>
            <Row
              flush
              keep={`${item.id}:decided`}
              mark={<Shuffle className={cx(MARK, "text-muted-foreground")} />}
              title={MORNING_WORDS.decisions(item.decided.length)}
              end={changed > 0 && <Badge variant="warning">{MORNING_WORDS.changingCount(changed)}</Badge>}
            >
              <div className="mx-4 mt-1 rounded-row border border-divider settings-rows">
                {item.decided.map((each, at) => {
                  const on = holds(changeWords(each));
                  return (
                    <Row key={at} keep={`${item.id}:decided:${at}`} title={<span className="text-foreground">{each.title}</span>} end={on && <Badge variant="warning">{MORNING_WORDS.changing}</Badge>}>
                      <p>{each.why}</p>
                      {each.other && (
                        <Then label={MORNING_WORDS.instead} words={each.other}>
                          {session && (
                            <Button size="sm" variant={on ? "ghost" : "soft"} onClick={() => flip(changeWords(each))}>
                              {on ? MORNING_WORDS.keep : MORNING_WORDS.change}
                            </Button>
                          )}
                        </Then>
                      )}
                    </Row>
                  );
                })}
              </div>
            </Row>
          </>
        )}
        {item.done.length > 0 && (
          <>
            <Heading count={item.done.length}>{MORNING_WORDS.done}</Heading>
            {item.done.map((each, at) => (
              <Row key={at} keep={`${item.id}:done:${at}`} mark={<Check className={cx(MARK, "text-success")} />} title={each.title}>
                <p>{each.proof}</p>
                {each.more && <AnswerRefs text={each.more} done><Markdown text={each.more} keep={`${item.id}:done:${at}:more`} /></AnswerRefs>}
              </Row>
            ))}
          </>
        )}
      </SettingsCard>
    </>
  );
}

/** Overnight's moments in the thread. */
export function OvernightRow({ item }: { item: OvernightItem }) {
  const session = useContext(SessionOfThread)?.id;
  return item.moment === "started" ? <ThreadLine icon={Moon}>Overnight since {hhmm(item.at)}</ThreadLine> : <Morning item={item} session={session} />;
}
