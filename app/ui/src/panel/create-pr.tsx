import { useEffect, useState } from "react";

import { openLink } from "../browser/links";
import { Button } from "../components/button";
import { CheckboxRow } from "../components/checkbox-row";
import { ConfirmForm } from "../components/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { Textarea } from "../components/textarea";
import { showToast } from "../components/toast";
import { errorText, run } from "../onboarding/api";
import { MergeDialog } from "../landing/pr-dialogs";
import type { PullRequest } from "../landing/pull-requests";
import { mergeBlocked, PR_WORDS } from "../../../shared/prs";
import { forcePushWords } from "../../../shared/update";
import { pastedRef } from "../pull-requests/route";
import { currentOwner } from "../shell/tab-store";
import type { Pr } from "./types";

/**
 * Create PR [D168]: a new branch if asked for, Commit and push local changes when there are some, Title
 * and Message (empty: the message writer's), head → base, then Create draft PR or Create PR. Each part Rust does only
 * once, so a retry after a refusal does what's left; refused, the dialog stays with what was written and GitHub's words.
 * A PR already there for the branch: Open PR in browser. A push refused as after a rebase offers Force push, behind a
 * confirm; it replaces the remote's copy only while that's still what the refusal saw.
 */
function CreatePrDialog({ ask, open, onOpenChange }: { ask: CreateAsk; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { owner, repo, branch, changed, draft: startDraft = false } = ask;
  // undefined while it's asked; null: no one could name it, so the PR needs a branch of its own.
  const [base, setBase] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    setBase(undefined);
    run(["host", owner, "base"])
      .then((reply) => setBase(String(reply.base) || null))
      .catch(() => setBase(null));
  }, [owner]);
  const [name, setName] = useState("");
  const [commit, setCommit] = useState(changed);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<"draft" | "ready" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // git's text a failed write left: it goes as it reads, an empty message too [D1222].
  const [note, setNote] = useState<string | null>(null);
  const [exists, setExists] = useState<string | null>(null);
  const [rebased, setRebased] = useState<{ why: string; remote: string; branch: string; lease: string; draft: boolean } | null>(null);
  const [confirming, setConfirming] = useState(false);
  // On its base (or no branch, or a base no one could name), the PR needs a new branch.
  const needsBranch = !branch || base === null || branch === base;
  // Only a field that shows is sent.
  const newName = needsBranch ? name.trim() : "";
  const create = (draft: boolean, lease?: { remote: string; branch: string; lease: string }) => {
    setBusy(draft ? "draft" : "ready");
    setError(null);
    const args = ["host", owner, "create", ...(newName ? ["--branch", newName] : []), ...(commit && changed ? ["--commit"] : []), "--title", title, "--message", message, ...((note || lease) && title.trim() ? ["--as-is"] : []), ...(draft ? ["--draft"] : []), ...(base ? ["--base", base] : []), ...(lease ? ["--force-remote", lease.remote, "--force-branch", lease.branch, "--force-lease", lease.lease] : [])];
    run(args)
      .then((reply) => {
        // What was written goes back as it is with the force push; confirm it directly without an intermediate button.
        if (reply.rebased)
          return (
            setTitle(String(reply.title ?? "")),
            setMessage(String(reply.message ?? "")),
            setRebased({ why: String(reply.why), remote: String(reply.remote), branch: String(reply.branch), lease: String(reply.lease), draft }),
            setConfirming(true)
          );
        setConfirming(false);
        setRebased(null);
        if (reply.existing) return setExists(String(reply.url));
        // The writer failed: git's text to edit, and nothing committed or pushed yet [D1222].
        if (reply.written === false) return (setTitle(String(reply.title ?? "")), setMessage(String(reply.message ?? "")), setNote(`${String(reply.why).trim().replace(/(?<![.!?])$/, ".")} Here's git's text instead: edit it, then create again.`));
        onOpenChange(false);
        setTitle("");
        setMessage("");
        setNote(null);
        showToast(`Created PR #${reply.number} for ${newName || branch}`, { tone: "success", actions: [{ label: "Open PR in browser", run: () => openLink(String(reply.url), { session: owner, inApp: true }) }] });
      })
      .catch((cause) => (setError(errorText(cause)), setConfirming(false), lease && setRebased(null)))
      .finally(() => setBusy(null));
  };
  const head = newName || (needsBranch ? PR_WORDS.newBranch : branch);
  // Never committed or pushed onto the base itself; nothing goes before the base is known or not.
  const blocked = Boolean(busy) || base === undefined || (needsBranch && (!newName || newName === base));
  const close = (next: boolean) => {
    if (busy) return;
    onOpenChange(next);
    if (!next) {
      setError(null);
      setExists(null);
      setRebased(null);
      setConfirming(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        {confirming && rebased ? (
          <ConfirmForm
            title={forcePushWords(rebased.branch, rebased.remote).title}
            description={forcePushWords(rebased.branch, rebased.remote).body}
            confirm={busy ? "Force pushing…" : "Force push"}
            destructive
            busy={Boolean(busy)}
            onConfirm={() => create(rebased.draft, rebased)}
            onCancel={() => (setConfirming(false), setRebased(null))}
          />
        ) : (
          <DialogHeader>
            <DialogTitle>{PR_WORDS.create}</DialogTitle>
            {exists && <DialogDescription>A pull request already exists for this branch</DialogDescription>}
          </DialogHeader>
        )}
        {confirming && rebased ? null : exists ? (
          <DialogFooter>
            <Button onClick={() => (openLink(exists, { session: owner, inApp: true }), close(false))}>Open PR in browser</Button>
          </DialogFooter>
        ) : (
          <>
            {needsBranch && <Input aria-label={PR_WORDS.newBranch} placeholder={PR_WORDS.newBranch} value={name} disabled={Boolean(busy)} onChange={(event) => setName(event.target.value)} />}
            {changed && <CheckboxRow label={PR_WORDS.commit} checked={commit} disabled={Boolean(busy)} onCheckedChange={setCommit} />}
            <label className="flex flex-col gap-1.5 text-sm">
              Title
              <Input placeholder="Title" value={title} disabled={Boolean(busy)} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Message
              <Textarea rows={4} placeholder="Description (leave empty to generate)" value={message} disabled={Boolean(busy)} onChange={(event) => setMessage(event.target.value)} />
            </label>
            <p className="truncate font-mono text-xs text-muted-foreground">
              {repo && `${repo} · `}
              {head} → {base ?? "-"}
            </p>
            {note && <p className="text-xs text-muted-foreground">{note}</p>}
            <ErrorLine error={error ?? rebased?.why} />
            <DialogFooter>
              {rebased ? (
                <Button onClick={() => setConfirming(true)}>Force push…</Button>
              ) : (
                <>
                  <Button variant="outline" disabled={blocked} onClick={() => create(!startDraft)}>
                    {busy === (startDraft ? "ready" : "draft") ? "Creating…" : startDraft ? PR_WORDS.create : PR_WORDS.createDraft}
                  </Button>
                  <Button disabled={blocked} onClick={() => create(startDraft)}>
                    {busy === (startDraft ? "draft" : "ready") ? "Creating…" : startDraft ? PR_WORDS.createDraft : PR_WORDS.create}
                  </Button>
                </>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Attach pull request [D169]: an existing PR (its link, owner/name#n or #n) joins the chat's PRs; the toast's
 * Undo takes it off again.
 */
function AttachPrDialog({ owner, open, onOpenChange }: { owner: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attach = async () => {
    const number = /^#?(\d+)$/.exec(text.trim())?.[1];
    const ref = pastedRef(text) ?? (number ? ((await run(["host", owner, "view", number])).pr?.ref as string | undefined) : undefined);
    if (!ref) throw new Error(PR_WORDS.attachHint);
    await run(["host", owner, "attach", ref]);
    return ref;
  };
  const go = () => {
    setBusy(true);
    setError(null);
    attach()
      .then((ref) => {
        onOpenChange(false);
        setText("");
        showToast("Pull request associated with this chat", { actions: [{ label: "Undo", run: () => void run(["host", owner, "detach", ref]).catch((cause) => showToast(errorText(cause), { tone: "error" })) }] });
      })
      .catch((cause) => setError(errorText(cause)))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && (onOpenChange(next), !next && setError(null))}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{PR_WORDS.attach}</DialogTitle>
        </DialogHeader>
        <Input autoFocus aria-label="Existing pull request" placeholder="Existing pull request" value={text} disabled={busy} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => event.key === "Enter" && text.trim() && go()} />
        <ErrorLine error={error} />
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={busy || !text.trim()} onClick={go}>
            Attach
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type CreateAsk = { owner: string; repo: string | null; branch: string | null; changed: boolean; draft?: boolean };
type Ask = ({ kind: "create" } & CreateAsk) | { kind: "attach"; owner: string } | { kind: "merge"; pr: PullRequest };

let showAsk: ((ask: Ask) => void) | null = null;

/** Opens Create PR, Attach pull request or Merge; PrDialogHost draws it, outside any popover that a click inside would close. */
export function openPrDialog(ask: Ask): void {
  showAsk?.(ask);
}

/** Where `openPrDialog` shows its dialog: mounted once. */
export function PrDialogHost() {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    showAsk = (next) => (setAsk(next), setOpen(true));
    return () => {
      showAsk = null;
    };
  }, []);
  if (!ask) return null;
  if (ask.kind === "merge") return <MergeDialog key={ask.pr.ref} pr={ask.pr} open={open} onOpenChange={setOpen} onDone={() => {}} />;
  return ask.kind === "create" ? <CreatePrDialog key={ask.owner} ask={ask} open={open} onOpenChange={setOpen} /> : <AttachPrDialog key={ask.owner} owner={ask.owner} open={open} onOpenChange={setOpen} />;
}

/** Merge from a row or ⌘K: a fresh read, then the reason it can't or the PR tab's Merge dialog. */
function mergePr(host: string, target: string, ref: string | null) {
  run(["host", host, "view", target])
    .then((reply) => {
      const live = reply.pr as PullRequest;
      const why = mergeBlocked(live);
      return why ? showToast(why, { tone: "error" }) : openPrDialog({ kind: "merge", pr: { ...live, owner: host, ref: live.ref ?? ref ?? undefined } });
    })
    .catch((cause) => showToast(errorText(cause), { tone: "error" }));
}

/** The branch the summary card in front shows, for ⌘K's PR commands [D170]. */
// shortcut: the card drawn last wins; with two sessions side by side, ⌘K acts on the later one.
export const frontBranch: { current: (CreateAsk & { remote: boolean; open: Pr | null }) | null } = { current: null };

/** ⌘K's PR commands for the session in front: Create PR and Create draft PR, or Merge PR and Open PR in browser. */
export function prCommands(): { id: string; title: string }[] {
  const at = frontBranch.current;
  if (!at || currentOwner() !== at.owner || !at.remote) return [];
  if (!at.open)
    return [
      { id: "pr-create", title: "Create PR" },
      { id: "pr-draft", title: "Create draft PR" },
    ];
  return [
    { id: "pr-merge", title: "Merge PR" },
    { id: "pr-open", title: "Open PR in browser" },
  ];
}

/** Runs one of prCommands'; false for any other command. */
export function runPrCommand(id: string): boolean {
  const at = frontBranch.current;
  if (!at || !id.startsWith("pr-")) return false;
  const { open, remote: _, ...ask } = at;
  if (id === "pr-create" || id === "pr-draft") openPrDialog({ kind: "create", ...ask, draft: id === "pr-draft" });
  else if (open && id === "pr-merge") mergePr(at.owner, open.repo ? `${open.repo}#${open.number}` : String(open.number), open.url ? pastedRef(open.url) : null);
  else if (open?.url && id === "pr-open") openLink(open.url, { session: at.owner, inApp: true });
  return true;
}
