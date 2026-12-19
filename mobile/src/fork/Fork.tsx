// Fork from an answer (`at`, its turn, as the desktop's icon under it) or the latest, as its ⋯ menu Fork (session/fork.tsx) and its places (thread/fork-menu.tsx)
// [D1063, D1068, D1081]: Rust's check first, unsigned; then the places it offers (a new worktree or new copies of a folder
// chat's repos, or the chat alone), signed, its fingerprint along, so Rust refuses if the answer changed meanwhile.
// Another agent is the model sheet's pick, another vendor's asked first; it goes where the one destination rule says.
import { useEffect, useRef, useState } from "react";
import { BranchAlt } from "../../../app/ui/src/icons";
import { forkAnother, forkArgs, type ForkOffer } from "../../../app/shared/session/fork";
import { asGroups, choiceOf, type ModelChoice, type ModelGroup, type ModelRow } from "../../../app/shared/session/model";
import { switchAsk } from "../../../app/shared/session/composer";
import { failure } from "../../../app/shared/session/run";
import { sessionId } from "../../../app/shared/session/side";
import { forkFiles, FORK_WORDS } from "../../../app/shared/words";
import { signed } from "../act/act";
import { confirm } from "../ask";
import { ModelSheet } from "../compose/ModelSheet";
import { forMac } from "../compose/state";
import { Spinning } from "../Loader";
import { lists } from "../mac/mac";
import { ErrorLine } from "../thread/rows/parts";
import { Card, icon, ListRow } from "../sheets/group";
import { Sheet } from "../sheets/Sheet";

/** Forks session `id` at answer `at`, else its latest, as the Mac names it; `onForked` opens the new session. */
export function Fork({ id, at, onForked, onClose }: { id: string; at?: string; onForked: (id: string, title: string) => void; onClose: () => void }) {
  const { run } = forMac();
  const [made] = useState(sessionId);
  const row = lists.get().rows.find((each) => each.id === id) as ModelRow | undefined;
  const [offer, setOffer] = useState<(ForkOffer & { at: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agents, setAgents] = useState<ModelGroup[]>();
  const [agentsError, setAgentsError] = useState<string>();
  const [picking, setPicking] = useState(false);
  // The place a fork is on its way to, one at a time.
  const [going, setGoing] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    // Rust's check on its latest answer, `at` naming it (a wake's own end too), unsigned like `--check` [D87].
    void run(at ? ["fork", id, "--check", at] : ["fork", id, "--latest"]).then((reply) => {
      if (!live.current) return;
      if (reply.ok) setOffer({ ...(reply as unknown as ForkOffer & { at: string }), ...(at ? { at } : {}) });
      else setError(failure(reply));
    });
    void run(["models", "--session", id]).then((reply) => live.current && (reply.ok ? setAgents(asGroups(reply.groups)) : setAgentsError(failure(reply))));
    return () => void (live.current = false);
  }, []);
  const go = async (where: string, to?: ModelChoice) => {
    if (!offer || going) return;
    setGoing(to ? "another" : where);
    setError(null);
    const forked = await signed(forkArgs(id, made, offer.at, where, offer.fingerprint, to));
    if (!live.current) return;
    setGoing(null);
    if (!forked.ok) return setError(failure(forked));
    onClose();
    onForked(String(forked.session ?? made), `Fork of ${row?.title ?? ""}`);
  };
  const current = offer?.agent ?? row?.backend ?? "";
  // The same agent forks natively; another vendor's agent asks first [D1081, D90].
  const another = async (choice: ModelChoice) => {
    if (!offer) return;
    if (choice.provider !== current) {
      const ask = switchAsk(agents?.find((group) => group.provider === choice.provider)?.label ?? choice.provider, true);
      if (!(await confirm({ title: ask.title, body: ask.description, confirm: ask.confirm }))) return;
    }
    void go(offer.default, choice);
  };
  const end = (place: string) => (going === place ? <Spinning /> : undefined);
  return (
    <Sheet fit title="Fork chat from here" onClose={onClose}>
      {offer ? (
        <Card>
          {offer.worktree ? (
            <ListRow icon={icon(BranchAlt)} title={offer.repos ? FORK_WORDS.repos : FORK_WORDS.worktree} line={forkFiles(offer)} end={end("worktree")} disabled={!!going} onPress={() => void go("worktree")} />
          ) : (
            <ListRow icon={icon(BranchAlt)} title={FORK_WORDS.chat} end={end("chat")} disabled={!!going} onPress={() => void go("chat")} />
          )}
          {forkAnother(agents) && (
            <ListRow icon={agents || agentsError ? icon(BranchAlt) : <Spinning />} title="Fork with another agent" line={agentsError} end={end("another")} disabled={!!going || !agents} onPress={() => setPicking(true)} />
          )}
        </Card>
      ) : error ? null : (
        <Spinning words="Checking this answer" />
      )}
      <ErrorLine error={error} xs />
      {/* Over this sheet, which stays, as a confirm is (Sheet's asks.Host): its pick goes once it has gone. */}
      {picking && agents ? <ModelSheet groups={agents} value={choiceOf(row) ?? { provider: current, model: "", effort: null }} accounts={null} onPick={(choice) => void another(choice)} onClose={() => setPicking(false)} /> : null}
    </Sheet>
  );
}
