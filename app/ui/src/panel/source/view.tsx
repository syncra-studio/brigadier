import { useEffect } from "react";

import { useOnline, useRow } from "../../daemon";
import { isHome } from "../../shell/tab-store";
import { isWorking as working, restoreCheckout, retryGit, type Target, useGit } from "../git";
import { name, named, readBranches, useBranchOp } from "./branch-ops";
import type { BranchOps, SourceData, SourceOps } from "./data";

/** The branch item's moves on `target`'s checkout, Rust's [D1020, D1021]; `moved` once Rust has made one. */
export function branchOps(target: Target, branch: string, moved?: () => void): BranchOps {
  return {
    read: (done) => readBranches(target, done),
    switchTo: (to, remote) => {
      const localName = remote && to.includes("/") ? to.slice(to.indexOf("/") + 1) : to;
      name(target, ["switch", to, ...(remote ? ["--remote"] : [])], localName, moved);
    },
    create: (to, from) => name(target, ["create", to, ...(from ? ["--from", from] : [])], to, moved),
  };
}

/**
 * `owner`'s checkout as the summary card shows it, and Rust's moves on it [D1145].
 */
export function useSource(owner: string): { data: SourceData; ops: SourceOps } {
  const git = useGit(owner);
  const daemon = useOnline();
  const offline = !daemon;
  const row = useRow(isHome(owner) ? undefined : owner);
  const op = useBranchOp(git.target);
  // The new name shows until the watch reads it.
  const branch = git.source?.branch ?? null;
  // The folder's quick pick opens on a list read as the card shows, once connected: offline it would only say so [D462].
  const folder = git.source?.checkout === "folder";
  useEffect(() => {
    if (git.target && folder && !offline) readBranches(git.target, () => {}, true);
  }, [git.target, folder, daemon]);
  useEffect(() => {
    if (git.target && op.naming && op.naming === branch) named(git.target);
  }, [git.target, op.naming, branch]);
  return {
    data: {
      source: git.source,
      error: git.error,
      retrying: git.retrying,
      offline: offline && git.source !== null,
      naming: op.naming,
      // The session's own agent; a project folder's sessions are guarded in Rust [D1082, D1208].
      agentWorking: !isHome(owner) && working(row),
      readAtMs: git.readAtMs,
      truth: git.truth,
      restoring: git.restoring,
      restoreError: git.restoreError,
      freshness: git.truth?.base ?? null,
    },
    ops: {
      retry: retryGit,
      branch: git.target ? branchOps(git.target, branch ?? "the branch") : undefined,
      restore: restoreCheckout,
    },
  };
}
