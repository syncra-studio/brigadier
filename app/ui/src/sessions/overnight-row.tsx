import { type ReactNode, useContext, useSyncExternalStore } from "react";

import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { SeenImages } from "../components/thread/image";
import { ThreadLine } from "../components/thread/line";
import { AssistantMessage } from "../components/thread/message";
import { Check, ChevronRightAlt, Moon, Shuffle, Sun } from "../icons";
import { openReview } from "../panel/open";
import { draftOf, onDraft } from "../session/draft";
import { putBack } from "../session/side";
import type { Item } from "../thread/item";
import { useKept } from "../thread/kept";
import { Markdown } from "../thread/markdown";
import { AnswerRefs } from "../thread/refs";
import { duration, hhmm } from "../thread/words";
import { plainText } from "../../../shared/draft";
import { tidy } from "../../../shared/markdown";
import { changeWords, leftWords, MORNING_WORDS, morningTally } from "../../../shared/thread";

type OvernightItem = Extract<Item, { kind: "overnight" }>;
type Report = Extract<OvernightItem, { moment: "report" }>;

/** The morning's words, drawn as any answer's. */
function Words({ text, keep }: { text: string; keep: string }) {
  const shaped = tidy(text);
  return (
    <AnswerRefs text={shaped} done>
      <Markdown text={shaped} keep={keep} />
    </AnswerRefs>
  );
}

/** A part done, or a choice made, in the list its last line opens. */
function Part({ mark, title, children }: { mark: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      {mark}
      <div className="flex min-w-0 flex-1 flex-col gap-1 wrap-anywhere">
        <p>{title}</p>
        <div className="text-muted-foreground">{children}</div>
      </div>
    </li>
  );
}

const noopSubscribe = () => () => {};

/**
 * The morning, as any answer: does it work, with what was seen; what is left; Try it and Review changes; and one line
 * opening to the parts done and the choices made, each of which can be changed.
 */
function Morning({ item, session }: { item: Report; session: string | undefined }) {
  const [open, setOpen] = useKept(`${item.id}:more`);
  // Into the composer, never sent: the user says more or sends it. Taken out, its words leave the composer.
  const put = (words: string) => session && putBack(session, words, true);
  const take = (words: string) => session && putBack(session, "", true, null, { was: words, now: "" });
  // What's changed is what the composer holds now: edited, sent or cleared, it's no longer.
  const watchDraft = open && Boolean(session) && item.decided.length > 0;
  const changedMask = useSyncExternalStore(watchDraft ? onDraft : noopSubscribe, () => {
    if (!watchDraft || !session) return "";
    const draft = draftOf(session);
    const typed = draft ? plainText(draft.parts) : "";
    return item.decided.map((each) => (typed.includes(changeWords(each)) ? "1" : "0")).join("");
  });
  const left = leftWords(item);
  const tally = morningTally(item);
  return (
    <>
      <ThreadLine icon={Sun}>
        {item.back === false ? "Ended" : "Back"} at {hhmm(item.at)}, after {duration(item.ms)}
      </ThreadLine>
      <div className="pt-3">
        <AssistantMessage text={item.summary} final={false}>
          <div className="flex flex-col gap-3">
            <Words text={item.summary} keep={item.id} />
            <SeenImages pictures={item.pictures ?? []} />
            {left && <Words text={left} keep={`${item.id}:left`} />}
            <Collapsible open={open} onOpenChange={setOpen}>
              <div className="flex flex-wrap items-center gap-2">
                {item.url && (
                  <Button size="sm" nativeButton={false} render={<a href={item.url} target="_blank" rel="noreferrer" />}>
                    {MORNING_WORDS.tryIt}
                  </Button>
                )}
                {session && (
                  <Button size="sm" variant="outline" onClick={() => openReview(session, undefined, `night:${item.at - item.ms}-${item.at}`)}>
                    {MORNING_WORDS.review}
                  </Button>
                )}
                {tally && (
                  <CollapsibleTrigger className="group ms-auto flex cursor-pointer items-center gap-1 rounded-control text-xs text-muted-foreground hover:text-foreground focus-visible:focus-ring">
                    {tally}
                    <ChevronRightAlt className="size-icon-sm shrink-0 chevron-motion group-aria-expanded:rotate-90" />
                  </CollapsibleTrigger>
                )}
              </div>
              <CollapsibleContent>
                <ul className="flex flex-col gap-3 pt-3 text-label">
                  {item.done.map((each, at) => (
                    <Part key={`done:${at}`} mark={<Check className="mt-0.5 size-icon-md shrink-0 text-success" />} title={each.title}>
                      {each.proof}
                    </Part>
                  ))}
                  {item.decided.map((each, at) => {
                    const words = changeWords(each);
                    const changed = changedMask[at] === "1";
                    return (
                      <Part key={`decided:${at}`} mark={<Shuffle className="mt-0.5 size-icon-md shrink-0 text-muted-foreground" />} title={each.title}>
                        {each.why}
                        {each.other && (
                          <p>
                            {MORNING_WORDS.instead} {each.other}{" "}
                            {session && (
                              <Button size="inline" variant="link-blue" onClick={() => (changed ? take(words) : put(words))}>
                                {changed ? MORNING_WORDS.keep : MORNING_WORDS.change}
                              </Button>
                            )}
                          </p>
                        )}
                      </Part>
                    );
                  })}
                </ul>
              </CollapsibleContent>
            </Collapsible>
          </div>
        </AssistantMessage>
      </div>
    </>
  );
}

/** Overnight's moments in the thread. */
export function OvernightRow({ item }: { item: OvernightItem }) {
  const session = useContext(SessionOfThread)?.id;
  return item.moment === "started" ? <ThreadLine icon={Moon}>Overnight since {hhmm(item.at)}</ThreadLine> : <Morning item={item} session={session} />;
}
