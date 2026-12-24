// A folder chat's repos, as the desktop card's Changes lists them (panel/folder-changes.tsx) [D494, D341]: a claimed one,
// the chat's own copy, opens its review; one still in the folder itself is only shown.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import type { TouchedRepo } from "../../../app/shared/git";
import { forMac } from "../compose/state";
import { Skeleton } from "../Loader";
import { lists } from "../mac/mac";
import { refusal } from "../powers/powers";
import { color, radius } from "../theme";
import { ErrorState } from "../thread/rows/parts";
import { Card, chevron, group, ListRow } from "./group";
import { Counts } from "./Changes";

type Read = { folder: boolean; repos: TouchedRepo[] | null; error: string | null };

/** `stamp`: read again as it changes, what was read staying meanwhile; null reads nothing. `folder` false: not a folder chat, or its computer is older and doesn't say. */
export function useRepos(id: string, stamp: string | null): Read {
  const inFolder = useSyncExternalStore(lists.subscribe, () => {
    const { rows, projects } = lists.get();
    const project = rows.find((row) => row.id === id)?.project;
    return projects.some((each) => each.id === project && each.kind === "folder");
  });
  const [read, setRead] = useState<Omit<Read, "folder">>({ repos: null, error: null });
  const [old, setOld] = useState(false);
  const folder = inFolder && stamp !== null && !old;
  useEffect(() => {
    if (!folder) return;
    let live = true;
    void forMac().run(["source", id, "repos"]).then((reply) => {
      if (!live) return;
      if (reply.ok) setRead({ repos: reply.repos, error: null });
      else if (reply.error === "Not from the phone") setOld(true);
      else setRead((now) => ({ ...now, error: refusal(reply) }));
    });
    return () => void (live = false);
  }, [id, folder, stamp]);
  return { folder, ...read };
}

export function Repos({ repos, error, onPick, onRetry }: Read & { onPick: (repo: string) => void; onRetry: () => void }) {
  const row = (repo: TouchedRepo) => (
    <ListRow
      key={repo.name}
      icon={<View style={{ width: 6, height: 6, borderRadius: radius.capsule, backgroundColor: repo.claimed ? color.success : color.fillActive }} />}
      title={repo.name}
      line={repo.branch ?? "Unborn"}
      tone={repo.claimed ? undefined : color.mutedForeground}
      end={<>{repo.added + repo.removed > 0 ? <Counts insertions={repo.added} deletions={repo.removed} /> : null}{repo.claimed ? chevron : null}</>}
      onPress={repo.claimed ? () => onPick(repo.name) : undefined}
    />
  );
  return (
    <>
      {error ? <ErrorState summary={error} onRetry={onRetry} /> : null}
      {!repos ? !error && <Skeleton rows={3} words="Reading changed files…" /> : repos.length === 0 ? <Text style={group.empty}>No repos in this folder.</Text> : <Card>{[...repos.filter((each) => each.claimed), ...repos.filter((each) => !each.claimed)].map(row)}</Card>}
    </>
  );
}
