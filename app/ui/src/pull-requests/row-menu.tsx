import { openLink } from "../browser/links";
import { copyWithToast } from "../components/copy-button";
import { DropdownMenuItem, DropdownMenuSeparator } from "../components/menu";
import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { ArrowUpRight, Link } from "../icons";
import { Pin, Unpin } from "../icons/sidebar";
import { PullRequestClosed, PullRequestDraft, PullRequestOpen, Sparkles } from "../landing/icons";
import { PinMenuItem } from "../sidebar/pin-menu";
import { openReview } from "./review";
import { pinned, prName, type PrRow, togglePin } from "./route";

/** "5m", "21h", "3d". */
export function age(ms: number, now = Date.now()): string {
  const m = Math.max(0, Math.floor((now - ms) / 60_000));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}

/** A host's display name from a PR ref (`github.com/...#1` → "GitHub"), or null when unknown. */
function hostLabel(ref: string): string | null {
  const host = ref.split("#")[0]?.split("/")[0]?.toLowerCase();
  if (!host || !/[.:]/.test(host)) return null;
  if (host === "github.com") return "GitHub";
  if (host === "gitlab.com") return "GitLab";
  if (host === "bitbucket.org") return "Bitbucket";
  return host;
}

/** A row's host write: Rust's `host @ <verb> <ref>`; refused, it says why, and the sections read again either way. */
function write(verb: "draft" | "ready" | "close" | "reopen", row: PrRow, done: () => void): void {
  ask({ op: "run", args: ["host", "@", verb, row.ref] }, (reply) => {
    if (!reply.ok) showToast(String(reply.error), { tone: "error" });
    done();
  });
}

/**
 * A PR row's menu, the same in its "…" and on a right-click [D159 D177]: Open in a tab, Pin, Copy link, Open on host
 * (as the Browser link setting sends it), Review, Convert to draft or Mark ready, Close or Reopen.
 */
export function PrRowItems({ row, onOpen, onChanged }: { row: PrRow; onOpen: () => void; onChanged: () => void }) {
  const isPinned = pinned.use().some((each) => each.ref === row.ref);
  const open = row.state === "open";
  const host = hostLabel(row.ref);
  return (
    <>
      <DropdownMenuItem onClick={onOpen}>
        <PullRequestOpen />
        Open in a tab
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => togglePin(row)}>
        {isPinned ? <Unpin /> : <Pin />}
        {isPinned ? "Unpin" : "Pin"}
      </DropdownMenuItem>
      <PinMenuItem place={{ kind: "web", url: row.url, label: prName(row.ref) }} />
      <DropdownMenuItem onClick={() => copyWithToast(row.url, "link")}>
        <Link />
        Copy link
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => openLink(row.url)}>
        <ArrowUpRight />
        {host ? `Open on ${host}` : "Open in browser"}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => openReview(row)}>
        <Sparkles />
        Review
      </DropdownMenuItem>
      {open && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => write(row.draft ? "ready" : "draft", row, onChanged)}>
            {row.draft ? <PullRequestOpen /> : <PullRequestDraft />}
            {row.draft ? "Mark ready" : "Convert to draft"}
          </DropdownMenuItem>
        </>
      )}
      {row.state !== "merged" && (
        <DropdownMenuItem variant={open ? "destructive" : "default"} onClick={() => write(open ? "close" : "reopen", row, onChanged)}>
          {open ? <PullRequestClosed /> : <PullRequestOpen />}
          {open ? "Close" : "Reopen"}
        </DropdownMenuItem>
      )}
    </>
  );
}
