// A fake read of one PR, enough for today's PR view (landing/pr-tab.tsx) to draw without a daemon.
import type { PrState, PullRequest } from "../../src/landing/pull-requests";

const NOW = Date.now();
const H = 3_600_000;

export function fakePr({ number, repo, title, author, head, state, add, del, hours }: { number: number; repo: string; title: string; author: string; head: string; state: PrState; add: number; del: number; hours: number }): PullRequest {
  const at = NOW - hours * H;
  const commits = [
    { sha: "a1b2c3d", message: "Relay pings while idle", author, atMs: at },
    { sha: "d4e5f6a", message: "Reconnect with backoff", author, atMs: at + H },
    { sha: "4f9c2e1", message: "Test the idle drop", author, atMs: at + 2 * H },
  ];
  return {
    id: `${repo}#${number}`,
    number,
    title,
    url: `https://github.com/brigadier-sh/${repo}/pull/${number}`,
    repo: `brigadier-sh/${repo}`,
    labels: ["ui"],
    head: "4f9c2e1",
    host: "GitHub",
    state,
    status: state === "merged" ? "merged" : state === "draft" ? "draft" : "review_needed",
    blockers: null,
    branch: head,
    base: "main",
    openedBy: author,
    links: { author: `https://github.com/${author}`, repo: `https://github.com/brigadier-sh/${repo}`, branch: null },
    openedAtMs: at,
    checkedAtMs: NOW - 60_000,
    problem: null,
    checks: [
      { id: "c1", name: "ci / test", state: "passed", durationMs: 312_000, logTail: null, url: null },
      { id: "c2", name: "ci / lint", state: "passed", durationMs: 48_000, logTail: null, url: null },
    ],
    comments: [{ id: "m1", author: "mira-k", path: null, line: null, body: "Tried it on the train's Wi-Fi: it comes back within a second now.", atMs: at + 2 * H, url: null }],
    events: [{ id: "e1", atMs: at, kind: "opened", actor: author, detail: null }],
    body: `## What\n\n${title}.\n\n## Why\n\nIt dropped after a long idle on a slow link and never came back without a restart.\n\n## Checked\n\n- Ran the relay suite\n- Left it idle 10 minutes on a throttled link`,
    additions: add,
    deletions: del,
    files: 6,
    commitCount: 3,
    commits,
    reviewers: [
      { login: "sgolban", state: "requested" },
      { login: "jonas", state: "commented" },
    ],
    timeline: [
      { kind: "commits", id: "t1", atMs: at, actor: author, commits },
      { kind: "comment", id: "m1", atMs: at + 2 * H, actor: "mira-k" },
    ],
    mergeState: "clean",
    onBranch: false,
    // Writable, so the toolbar shows Review, Approve and Merge as it does for the viewer.
    ref: `github.com/brigadier-sh/${repo}#${number}`,
    node: "PR_fake",
    viewer: "sgolban",
    canEdit: true,
    authored: author === "sgolban",
  };
}
