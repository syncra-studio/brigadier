import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Reload } from "../icons";
import { store } from "../onboarding/api";
import { PullRequestClosed, PullRequestDraft, PullRequestMerged, PullRequestOpen } from "./icons";
import { STATE_WORDS } from "./pr-words";
import type { PrState } from "./pull-requests";

/** What every PR part shares: the time to measure from, and how to open its pages on the host. */
export type Sends = {
  now: number;
  offline: boolean;
  onOpen: (url: "pr" | { check: string } | { comment: string } | { url: string }) => void;
  /** A write went, or GitHub refused it: read the PR again. */
  onChanged: () => void;
};

const STATE_ICONS = {
  open: <PullRequestOpen className="text-success" />,
  draft: <PullRequestDraft className="text-muted-foreground" />,
  merged: <PullRequestMerged className="text-pr-purple" />,
  closed: <PullRequestClosed className="text-destructive" />,
};

/** A PR's state as its icon, coloured, its word the tooltip's [D609]. */
export const StateIcon = ({ state, className }: { state: PrState; className?: string }) => (
  <span role="img" aria-label={STATE_WORDS[state]} title={STATE_WORDS[state]} className={cx("flex svg:size-icon-sm", className)}>
    {STATE_ICONS[state]}
  </span>
);

// The logins whose picture Rust has kept: shown at once from then on.
const pictured = new Set<string>();
// Counts them, so every avatar shown takes a picture as it's learnt.
const learnt = store(0);
const learn = (login: string) => (pictured.add(login), learnt.set(pictured.size));
// Held loaded, so a picture's first show paints at once.
const held = new Map<string, HTMLImageElement>();

/** Loads these people's pictures ahead of their first show; one Rust is still fetching is asked for again. */
export function warmAvatars(logins: Iterable<string>, tries = 3): void {
  for (const login of logins) {
    if (held.has(login)) continue;
    const image = new Image();
    image.onload = () => learn(login);
    image.onerror = () => (held.delete(login), tries > 0 && setTimeout(() => warmAvatars([login], tries - 1), 2000));
    held.set(login, image);
    image.src = `/avatar/${encodeURIComponent(login)}`;
  }
}

/**
 * Who, as their picture once Rust keeps it, else their initial in the same circle [D614, D615]. `at`: the read that
 * named them; a new one looks again for a picture not kept yet, which takes the initial's place with no loader.
 */
export function Avatar({ login: who, at = 0, size = "size-5", untitled }: { login: string | null; at?: number | null; size?: string; untitled?: boolean }) {
  learnt.use();
  // A deleted account has none: GitHub's ghost.
  const login = who || "ghost";
  const src = `/avatar/${encodeURIComponent(login)}`;
  return (
    <span title={untitled ? undefined : login} className={cx("flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-2xs font-medium text-foreground uppercase", size)}>
      {pictured.has(login) ? (
        <img alt="" src={src} className="size-full object-cover" />
      ) : (
        <>
          {login[0]}
          <img
            key={at}
            hidden
            alt=""
            src={`${src}?at=${at}`}
            onLoad={() => learn(login)}
          />
        </>
      )}
    </span>
  );
}

/**
 * Check again: it reads the host now, the icon turning until it answers [D208]. No age beside it, so nothing shifts
 * as seconds pass [D656].
 */
export function CheckAgain({ busy, offline, onClick }: { busy: boolean; offline: boolean; onClick: () => void }) {
  return (
    <TooltipIconButton tooltip={offline ? "Reconnecting…" : "Check again"} size="icon-sm" disabled={offline || busy} onClick={onClick}>
      <Reload className={cx(busy && "animate-spin motion-reduce:animate-none")} />
    </TooltipIconButton>
  );
}
