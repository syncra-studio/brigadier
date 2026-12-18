import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { openLink } from "../browser/links";
import { ask, useOnline, useRow } from "../daemon";
import { errorText } from "../onboarding/api";
import { ASK } from "../pull-requests/review";
import { liveReviewChat } from "../pull-requests/route";
import { prWritten, sawPr } from "../pull-requests/sections";
import { HOME, isRef } from "../shell/tab-store";
import { dropPrPin } from "../sidebar/pin-store";
import { askInChat } from "./ask-in-chat";
import { useHost } from "./host";
import type { Sends } from "./pr-parts";
import { PrTab } from "./pr-tab";
import { FRESH_MS } from "./pr-words";
import type { PrComment, PullRequest } from "./pull-requests";

const MemoPrTab = memo(PrTab);

/**
 * The live Pull requests tab [D204, D207]: isolates daemon connectivity so unrelated sidebar row updates don't
 * re-render the PR tree.
 */
export function LivePrTab({ owner, target }: { owner: string; target: string }) {
  const online = useOnline();
  return <LivePrTabInner owner={owner} target={target} online={online} />;
}

/**
 * PR `target`'s last read, kept in the session's folder, painted at once, then read again only when older than the
 * watch's pace, on focus likewise, and on Check again [D208]. Review, Fix and Add to chat ask in the chat beside it,
 * nothing sent [D162 D165 D174]; every write reads it again.
 */
const LivePrTabInner = memo(function LivePrTabInner({ owner, target, online }: { owner: string; target: string; online: boolean }) {
  const host = useHost(owner);
  // `n`, `owner/name#n`, or `host/group/.../name#n` for another repository's PR [D213].
  const hash = target.lastIndexOf("#");
  const full = hash < 0 ? null : target.slice(0, hash);
  const parts = full?.split("/") ?? [];
  const repo = full ? (parts.length >= 3 && /[.:]/.test(parts[0]!) ? parts.slice(1).join("/") : full) : null;
  const number = Number(target.slice(hash + 1));
  // In a chat's own tab, needing no checkout; unlike a review chat's, the chat doesn't know which PR that is.
  const named = isRef(target) && owner !== HOME && owner !== liveReviewChat(target);
  const ownerRow = useRow(owner);
  const row = ownerRow?.prs?.prs.find((each) => each.number === number && [repo, full].includes(each.repo ?? null));
  const [pr, setPr] = useState<PullRequest>();
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const latest = useRef<PullRequest>(undefined);
  latest.current = pr;
  // A newer read never gives way to an older one; the Pull Requests lists take it too.
  const land = useCallback((next: PullRequest) => (sawPr(next), setPr((now) => (now && (now.checkedAtMs ?? 0) > (next.checkedAtMs ?? 0) ? now : { ...next, owner: host }))), [host]);
  // One read at a time: one asked while another is out runs once that answers, so an action's is never lost.
  const reading = useRef(false);
  const again = useRef(false);
  const read = useCallback(() => {
    if (reading.current) return void (again.current = true);
    reading.current = true;
    setChecking(true);
    ask({ op: "run", args: ["host", host, "view", target] }, (reply) => {
      reading.current = false;
      if (again.current) {
        again.current = false;
        return read();
      }
      setChecking(false);
      if (reply.ok) {
        land(reply.pr);
        setError(undefined);
      } else if (reply.error !== "disconnected") {
        // A read that fails keeps the last one on screen with why [D1009]; one its host says isn't there (host/view.rs) leaves the sidebar.
        setError(String(reply.error));
        if (String(reply.error).startsWith("No such pull request")) dropPrPin(target);
      }
    });
  }, [host, target, land]);
  const stale = useCallback(() => Date.now() - (latest.current?.checkedAtMs ?? 0) > FRESH_MS, []);
  // The kept read at once, and again whenever the row says a newer one was kept; a stale one is read afresh.
  useEffect(() => {
    if (!online) return;
    ask({ op: "run", args: ["host", host, "view", target, "kept"] }, (reply) => {
      if (reply.ok && reply.pr) land(reply.pr);
      latest.current = reply.ok && reply.pr && (!latest.current || reply.pr.checkedAtMs > (latest.current.checkedAtMs ?? 0)) ? reply.pr : latest.current;
      if (stale()) read();
    });
  }, [online, host, target, row?.viewedAtMs, land, stale, read]);
  // The watch reads a named PR's row only, not its page: the page is read again as its row changes.
  const said = named && row && JSON.stringify({ ...row, viewedAtMs: 0 });
  const heard = useRef(said);
  useEffect(() => {
    const was = heard.current;
    heard.current = said;
    if (online && was && said && was !== said) read();
  }, [online, said, read]);
  useEffect(() => {
    if (!online) return;
    const focus = () => stale() && read();
    addEventListener("focus", focus);
    return () => removeEventListener("focus", focus);
  }, [online, stale, read]);
  // On the Pull Requests page no watch reads it: it's read here while shown, every 30s while its checks run, else every 2m while open.
  const open = pr?.state === "open" || pr?.state === "draft";
  const pace = host === "@" && online && open ? (pr!.checks.some((each) => each.state === "running") ? 30_000 : 120_000) : 0;
  useEffect(() => {
    if (!pace) return;
    const timer = setInterval(() => document.hidden || Date.now() - (latest.current?.checkedAtMs ?? 0) < pace / 2 || read(), pace);
    return () => clearInterval(timer);
  }, [pace, read]);

  const onReview = useCallback(
    (instructions: string) => void askInChat(owner, null, { text: [ASK, instructions, named && latest.current?.url].filter(Boolean).join("\n\n") }),
    [owner, named],
  );
  const onFix = useCallback(
    (focus: "checks" | "conflicts" | "comments", check?: string) => {
      const current = latest.current;
      if (!current) return;
      void askInChat(owner, check ? { ...current, checks: current.checks.filter((each) => each.id === check) } : current, { focus }).catch((cause) => setError(errorText(cause)));
    },
    [owner],
  );
  const onAddToChat = useCallback(
    (c: PrComment) =>
      void askInChat(owner, null, {
        text: `${c.author}${c.path ? ` on ${c.path}${c.line === null ? "" : `:${c.line}`}` : ""} (${c.url ?? latest.current?.url}):\n${c.body.split("\n").map((line) => `> ${line}`).join("\n")}\n\n`,
      }),
    [owner],
  );
  const onChanged = useCallback(() => {
    read();
    prWritten();
    // A named PR's read leaves the chat's card as it was: its watch reads it now.
    if (named) ask({ op: "git_refresh", session: owner });
  }, [read, named, owner]);
  const onOpen = useCallback<Sends["onOpen"]>((what) => {
    const current = latest.current;
    const url =
      what === "pr"
        ? current?.url
        : "url" in what
          ? what.url
          : "check" in what
            ? current?.checks.find((c) => c.id === what.check)?.url
            : current?.comments.find((c) => c.id === what.comment)?.url;
    if (url) openLink(url);
  }, []);
  const now = useMemo(() => Date.now(), [pr?.checkedAtMs]);
  const sends = useMemo<Sends>(() => ({ now, offline: !online, onChanged, onOpen }), [now, online, onChanged, onOpen]);

  return (
    <MemoPrTab
      owner={owner}
      target={target}
      pr={pr}
      row={row}
      error={error}
      checking={checking}
      onCheck={read}
      onReview={onReview}
      onFix={onFix}
      onAddToChat={onAddToChat}
      sends={sends}
    />
  );
});
