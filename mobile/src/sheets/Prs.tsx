// A session's pull requests, as the desktop's panel/card-prs.tsx and create-pr.tsx: the card's PRs, open ones first and
// the merged behind Merged PRs unless they are all there is; one opened shows its last read, then a fresh one, with Detach. Attach takes a link,
// owner/name#n or #n. Create PR asks the base it lands into, then shows the repository, head → base, the title and
// message whole before it's confirmed: it publishes to the git host as written, so the Mac's message writer isn't asked. A chat on its
// base needs a new branch first, whose own remote may be another repository: that one is made on the Mac.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { pastedRef, PR_WORDS, STATE_WORDS } from "../../../app/shared/prs";
import { ago, type Pr } from "../../../app/shared/rows";
import { failure } from "../../../app/shared/session/run";
import { ChevronRight, ChevronUp, PR_LOOK } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { Input } from "../kit";
import { forMac } from "../compose/state";
import { macNow } from "../link";
import { lists } from "../mac/mac";
import type { Power } from "../powers/powers";
import { Toggle } from "../settings/parts";
import { color, colorOf, space } from "../theme";
import type { PullRequest } from "../../../app/shared/pull-requests";
import { PrDetail } from "../prs/Detail";
import { AskPr } from "../prs/Ask";
import { prChat } from "../prs/open";
import { sheet } from "./open";
import { ErrorLine } from "../thread/rows/parts";
import { Card } from "./group";
import { Line, Sheet, st } from "./Sheet";

const stateOf = (pr: Pick<Pr, "state" | "draft">) => (pr.state === "open" && pr.draft ? "draft" : pr.state);

function PrLine({ pr, onPress }: { pr: Pr; onPress: () => void }) {
  // A state a newer Mac names draws as an open PR.
  const { Icon, tint } = PR_LOOK[stateOf(pr)] ?? PR_LOOK.open;
  return (
    <Line icon={<Icon width={17} height={17} color={colorOf(tint.replace("text-", ""))} />} onPress={onPress} end={<Text style={st.muted}>{STATE_WORDS[stateOf(pr)]}</Text>}>
      <Text style={st.lineText} numberOfLines={2}>
        PR #{pr.number} <Text style={{ color: color.mutedForeground }}>{pr.title}</Text>
      </Text>
    </Line>
  );
}

/** The card's PRs; Attach and Create PR at the end. */
export function Prs({ id, onClose, onOpen, onAttach, onCreate }: { id: string; onClose: () => void; onOpen: (pr: Pr) => void; onAttach: () => void; onCreate: () => void }) {
  const kept = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === id)?.prs);
  const [merged, setMerged] = useState(false);
  const prs = kept?.prs ?? [];
  const done = prs.filter((pr) => pr.state === "merged");
  const onlyMerged = done.length === prs.length;
  const line = (pr: Pr) => <PrLine key={`${pr.repo ?? ""}#${pr.number}`} pr={pr} onPress={() => onOpen(pr)} />;
  return (
    <Sheet
      title={PR_WORDS.title}
      description={prs.length === 0 ? PR_WORDS.none : undefined}
      onClose={onClose}
      footer={
        <View style={css.wrap}>
          <DialogButton title={PR_WORDS.attach} variant="secondary" size="lg" onPress={onAttach} />
          <DialogButton title={PR_WORDS.create} size="lg" onPress={onCreate} />
        </View>
      }
    >
      {prs.length > 0 && <Card>
        {prs.filter((pr) => pr.state !== "merged").map(line)}
        {(merged || onlyMerged) && done.map(line)}
        {done.length > 0 && !onlyMerged && (
          <Line icon={merged ? <ChevronUp width={13} height={13} color={color.mutedForeground} /> : <ChevronRight width={13} height={13} color={color.mutedForeground} />} onPress={() => setMerged(!merged)}>
            <Text style={st.muted}>{merged ? PR_WORDS.hideMerged : PR_WORDS.merged}</Text>
          </Line>
        )}
      </Card>}
      {kept?.error ? <ErrorLine error={["Couldn't check", kept.okAt && ago(kept.okAt, Date.now()), kept.error.split("\n")[0]].filter(Boolean).join(" · ")} xs /> : null}
    </Sheet>
  );
}

/** One PR uses the same detail as the drawer's cross-project inbox. */
export function PrView({ id, pr, onClose }: { id: string; pr: Pr; onClose: () => void }) {
  const [asking, setAsking] = useState<PullRequest | null>(null);
  const target = pr.url ? pastedRef(pr.url) : null;
  return <Sheet title={pr.title} onClose={onClose}>
    {!target ? <ErrorLine error="This pull request has no address to read it by." xs /> : asking ? <AskPr pr={asking} session={id} onCancel={() => setAsking(null)} onOpen={(chat, title) => {
      sheet.set(null);
      if (chat !== id) prChat.set({ id: chat, title });
    }} /> : <PrDetail id={id} target={target} onUrl={(url) => void Linking.openURL(url)} onAsk={setAsking} onDetached={onClose} />}
  </Sheet>;
}

/** Attach pull request: a link, owner/name#n, or #n of the session's own repository. */
export function AttachPr({ id, onClose }: { id: string; onClose: () => void }) {
  const { run } = forMac();
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    const number = /^#?(\d+)$/.exec(words.trim())?.[1];
    const repo = number ? (await run(["host", id, "base"])).repo : null;
    const ref = pastedRef(words) ?? (number && repo ? `${repo}#${number}` : null);
    const reply = ref ? await run(["host", id, "attach", ref]) : { ok: false, error: PR_WORDS.attachHint };
    setBusy(false);
    if (reply.ok) return onClose();
    setError(failure(reply));
  };
  return (
    <Sheet
      title={PR_WORDS.attach}
      onClose={onClose}
      footer={<DialogButton title="Attach" size="lg" busy={busy} disabled={!words.trim()} onPress={() => void go()} />}
    >
      <Input label="Existing pull request" autoFocus autoCapitalize="none" autoCorrect={false} editable={!busy} value={words} onChange={setWords} />
      <ErrorLine error={error} xs />
    </Sheet>
  );
}

/** What's typed into Create PR, by computer and chat, till the computer says the pull request is there: its confirm
 *  takes the form's place, and a cancel or a refusal (`error`) comes back to it. */
type PrDraft = { commit: boolean; title: string; message: string; error: string | null };
const prDrafts = new Map<string, PrDraft>();
const prKey = (id: string) => `${macNow()}\n${id}`;
/** Create PR's `id` was refused with `error`, or is done (null). */
export const prCreated = (id: string, error: string | null) => {
  const was = prDrafts.get(prKey(id));
  if (error === null) prDrafts.delete(prKey(id));
  else if (was) prDrafts.set(prKey(id), { ...was, error });
};

/**
 * Create PR: Commit and push when there are changes, Title and Message, then Create PR or Create draft PR, each the
 * confirm sheet of exactly what is published.
 */
export function CreatePr({ id, onClose, onAsk }: { id: string; onClose: () => void; onAsk: (power: Power) => void }) {
  const { run } = forMac();
  // undefined while it's asked; null: no one could name it.
  const [at, setAt] = useState<{ base: string | null; repo: string | null; branch: string | null; changed: boolean } | null | undefined>(undefined);
  const [key] = useState(() => prKey(id));
  const [draft, setDraft] = useState<PrDraft>(() => prDrafts.get(key) ?? { commit: true, title: "", message: "", error: null });
  const { commit, title, message } = draft;
  const change = (next: Partial<PrDraft>) => {
    const now = { ...(prDrafts.get(key) ?? draft), ...next };
    prDrafts.set(key, now);
    setDraft(now);
  };
  useEffect(() => {
    void Promise.all([run(["host", id, "base"]), run(["source", id, "status"])]).then(([base, status]) =>
      setAt(base.ok === false ? null : { base: base.base || null, repo: base.repo ?? null, branch: status.git?.head?.branch ?? null, changed: (status.git?.files?.length ?? 0) > 0 }),
    );
  }, [id]);
  const onBase = !at?.branch || at.branch === at.base;
  const head = at?.branch ?? "-";
  const blocked = !at?.base || !at.repo || onBase || !title.trim();
  const ask = (asDraft: boolean) => {
    if (!at?.base || !at.repo) return;
    const doCommit = commit && at.changed;
    const args = ["host", id, "create", ...(doCommit ? ["--commit"] : []), "--title", title.trim(), "--message", message.trim(), "--as-is", ...(asDraft ? ["--draft"] : []), "--base", at.base, "--head", head, "--repo", at.repo];
    const lines = [at.repo, `${head} → ${at.base}`, `${asDraft ? "Draft: " : ""}${title.trim()}`, ...(doCommit ? [PR_WORDS.commit] : []), ...(message.trim() ? ["", message.trim()] : [])];
    change({ error: null });
    onAsk({ title: PR_WORDS.ask, body: PR_WORDS.askBody, shown: lines.join("\n"), args, confirm: PR_WORDS.create });
  };
  return (
    <Sheet
      title={PR_WORDS.create}
      pin
      description={at === null ? "Couldn't read this chat's branch." : at && !at.base ? PR_WORDS.noBase(false) : at && onBase ? PR_WORDS.onBase(false) : undefined}
      onClose={onClose}
      footer={
        <>
          <DialogButton title={PR_WORDS.createDraft} variant="secondary" size="lg" disabled={blocked} onPress={() => ask(true)} />
          <DialogButton title={PR_WORDS.create} size="lg" disabled={blocked} onPress={() => ask(false)} />
        </>
      }
    >
      {at?.changed ? (
        <Card>
          <Line end={<Toggle label={PR_WORDS.commit} on={commit} onChange={(commit) => change({ commit })} />}>
            <Text style={st.lineText}>{PR_WORDS.commit}</Text>
          </Line>
        </Card>
      ) : null}
      <Input label={PR_WORDS.titleField} value={title} onChange={(title) => change({ title })} />
      <Input label={PR_WORDS.message} placeholder={PR_WORDS.messageHint} textStyle={{ minHeight: space(30) }} multiline value={message} onChange={(message) => change({ message })} />
      <Text style={css.mono} numberOfLines={1}>{`${at?.repo ? `${at.repo} · ` : ""}${head} → ${at?.base ?? "-"}`}</Text>
      <ErrorLine error={draft.error} xs />
    </Sheet>
  );
}

const css = StyleSheet.create({
  // Two capsules too wide for one line take two.
  wrap: { flex: 1, flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: space(2) },
  mono: { fontSize: 13, color: color.mutedForeground },
  comment: { gap: space(1) },
});
