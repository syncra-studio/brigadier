// A mockup's Review view [mockup-rebuild D23, D41, D79, D16 flow 35]: the reviewer's own browser tab, 4.18's as it is (its
// working mark, pointer, Take over and Continue), shown here and nowhere in the strip; above it the review's line, below it
// each finding as its author triaged it, or why there was no review.
import { BrowserTab } from "../browser/tab";
import { BrowserTabIcon } from "../browser/tab-icon";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { Check, Spinner, X } from "../icons";
import { useTabs } from "../shell/tab-store";
import { useAskedTab } from "./store";
import { type Review, reviewRuns, reviewWords } from "../../../shared/mockup";

/** Its icon in the view switch: the reviewer's tab's, its working mark, once it has one; a spinner while it runs before that. */
export function ReviewTabIcon({ review }: { review: Review }) {
  if (review.page?.id) return <BrowserTabIcon tabId={review.page.id} />;
  return reviewRuns(review) ? <Spinner className="size-icon-sm shrink-0 animate-spin motion-reduce:animate-none" /> : null;
}

export function ReviewView({ owner, lead, worker, review, active }: { owner: string; lead: boolean; worker: string; review: Review; active: boolean }) {
  // The reviewer's tab, as Rust's strip keeps it; a session reusing the mockup has none of its own.
  // One it opened later and closed leaves its newest still open.
  const tabs = useTabs(owner).tabs.filter((each) => each.kind === "browser");
  const asked = useAskedTab(worker);
  // The tab it asked on, unless another agent works its page now: a verifier's page supersedes its reviewer's [D38].
  const page = tabs.find((each) => each.id === review.page?.id);
  const ask = tabs.find((each) => each.id === asked && (!page || each.driver === page.driver));
  const tab = ask ?? page ?? tabs.findLast((each) => Boolean(review.by) && each.driver === review.by);
  const runs = reviewRuns(review);
  return (
    <div data-slot="mockup-review" className="flex min-h-0 flex-1 flex-col">
      {tab ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <BrowserTab owner={owner} tab={tab} active={active} />
        </div>
      ) : (
        <EmptyState
          variant="centered"
          as="div"
          title={reviewWords(review)}
          // Where its page is now, as the record says who holds it [mockup-rebuild D23].
          // Not "hasn't opened" once it has, nor while its author fixes the findings [w36].
          detail={!review.page ? (["deciding", "reviewing"].includes(review.state) ? `${review.reviewer ?? "The reviewer"} hasn’t opened the screen yet. It shows here as it does.` : null) : !lead ? "Its page is in the lead’s chat." : review.page.driver === "user" ? "You took its page: it’s with your tabs." : runs ? "Its page is closed now. It shows here if it opens one again." : "Its page closed as the review ended."}
          className="min-h-0 flex-1 p-6"
        />
      )}
      {/* Beside its page, what the review says: "Reviewing · ‹model›", then its findings [mockup-rebuild D16 flow 35]. */}
      {tab && <p role="status" className="shrink-0 truncate border-t border-divider bg-background px-3 py-1.5 text-xs text-muted-foreground">{reviewWords(review)}</p>}
      {review.items.length > 0 && (
        <ul aria-label="Findings" className="flex max-h-40 shrink-0 flex-col gap-1 overflow-auto border-t border-divider bg-background px-3 py-2 text-sm">
          {review.items.map((item, i) => (
            <li key={i} className="flex min-w-0 items-baseline gap-2">
              {item.fixed ? <Check className="size-icon-sm shrink-0 text-success" /> : <X className="size-icon-sm shrink-0 text-muted-foreground" />}
              <span className={cx("shrink-0 text-xs", item.fixed ? "text-success" : "text-muted-foreground")}>{item.fixed ? "Fixed" : "Rejected"}</span>
              <span className="min-w-0 truncate">{item.text}</span>
              {item.why && <span className="min-w-0 truncate text-xs text-muted-foreground">{item.why}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
