import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { ErrorLine } from "../components/error-line";
import { SwitchAgentDialog } from "../components/composer/switch-agent";
import { SwitchDivider } from "../components/thread/cards";
import { errorText } from "../onboarding/api";
import { listOf } from "../session/model";
import type { Reset } from "../sidebar/words";
import type { Item } from "../thread/item";
import type { Connections } from "../../../shared/words";
import { accountId } from "../../../shared/accounts";
import { lookSwitch, switchSession, useAccounts } from "./api";
import { maskEmails } from "./parts";
import { agentHref } from "./providers";

/** The session a thread shows, for its switch row's one click; none outside a session. `asking`: a page in it waits on the user, said by a view beside the open chat. */
export const SessionOfThread = createContext<{ id: string; offline: boolean; reset?: Reset | null; asking?: boolean } | null>(null);

type Switch = Extract<Item, { kind: "switch" }>;

/**
 * A session's limit and the switch past it, as one row Rust changes in place [D51, D132], in the kit's switch shape
 * (D133), drawn by the kit's SwitchDivider. At the limit it offers the
 * one-click switch to another signed-in account of the same agent, the user choosing each time, or the way to add
 * one; a conversation the agent won't resume on this account offers a new one with a hand-off (D90 Q4). The click
 * shows at once as switching, and a refused one as failed with Try again, until Rust's row says switched [D30].
 */
export function SwitchRow({ item }: { item: Switch }) {
  const session = useContext(SessionOfThread);
  const { agents, error, switchAgents } = useAccounts();
  // `look`: its connections couldn't be read, so Try again asks again rather than switching unasked [D225].
  const [pending, setPending] = useState<{ account: string | undefined; to: string; auto?: boolean; error?: string; look?: boolean } | null>(null);
  // At its limit, or past an automatic switch that couldn't happen (Rust's `failed`): still the user's to move on.
  const live = (item.state === "limit" || item.state === "failed") && session !== null;

  const agent = agents?.find((a) => a.name === item.backend);
  const label = agent?.label ?? item.backend ?? "";
  const list = agent?.accounts?.list ?? [];
  const name = (id: string) => {
    const account = list.find((a) => a.id === id);
    // The login by its email too, as the model menu names it, half hidden [D129, D133].
    return account?.name ? maskEmails(account.name) : account?.check.email ? maskEmails(account.check.email) : id === "" ? "this computer's login" : "another account";
  };
  // Named as Rust names a side once switched: the account and its agent, or the agent alone with one login.
  const named = (id: string) => (agent?.accounts ? `${name(id)} (${label})` : label);
  // Never the login it's on: the computer's login is the row Providers merged it into (`own_login`).
  const on = (a: (typeof list)[number]) => a.id === accountId(agent, item.account ?? "");
  const others = list.filter((a) => !on(a) && a.check.signed_in === true && a.check.kept_apart !== false);
  // Only the newest choice's look counts; an older one's late reply is dropped.
  const looked = useRef(0);
  // Rust's row moved on (switching, failed, back to limit): its state is the truth, and a click's late reply is dropped.
  useEffect(() => {
    looked.current++;
    setPending(null);
  }, [item.id, item.state, item.error, item.to]);
  const go = (account: string | undefined, to: string, auto = false) => {
    if (!session) return;
    const mine = ++looked.current;
    setPending({ account, to, auto });
    // Taken: Rust's row says the rest; refused: failed with Try again.
    switchSession(session.id, account, auto).then(
      () => mine === looked.current && setPending(null),
      (cause) => mine === looked.current && setPending({ account, to, auto, error: errorText(cause) }),
    );
  };
  const [asking, setAsking] = useState<{ account: string; connections: Connections } | null>(null);
  // A login the user picks whose connections differ asks first, naming them [D225].
  const ask = (account: string) => {
    if (!session) return;
    const mine = ++looked.current;
    // Shown at once as switching while its connections are read, as a click always was [D30].
    setPending({ account, to: named(account) });
    lookSwitch(session.id, account, item.backend ?? "").then(
      (c) => mine === looked.current && (c.gained.length || c.lost.length ? (setPending(null), setAsking({ account, connections: c })) : go(account, named(account))),
      (cause) => mine === looked.current && setPending({ account, to: named(account), error: errorText(cause), look: true }),
    );
  };
  const link = (key: string, text: string, onClick: () => void) => (
    <Button key={key} variant="link-blue" size={null} disabled={session?.offline || (pending !== null && !pending.error)} onClick={onClick}>
      {text}
    </Button>
  );

  // The shape the row draws: Rust's, with the click's pending state over it while Rust's still reads limit.
  const row: Switch =
    live && pending ? { ...item, state: pending.error ? "failed" : "switching", to: pending.to, automatic: pending.auto === true, error: pending.error } : item;
  // What follows the limit's words. Kept in every state within a session, so the row keeps its room as it moves on.
  let actions: ReactNode = null;
  if (session !== null && item.reason === "unresumable") {
    actions = link("new", "Start a new conversation", () => go(undefined, "a new conversation"));
  } else if (session !== null && agents !== undefined) {
    if (!agent?.accounts) actions = <span>· {label} keeps one login</span>;
    else if (others.length === 0) {
      // Set to move on to another agent, a limit just hit is about to: "no other account" is no dead end till that fails.
      actions = !(item.state === "limit" && switchAgents) && (
        <>
          <span>· no other signed-in {label} account</span>
          <a href={agentHref(item.backend ?? "")} className="shrink-0 text-link hover:underline">
            Add an account
          </a>
        </>
      );
    } else actions = others.map((a) => link(a.id, `Switch to ${name(a.id)}`, () => ask(a.id)));
  }

  return (
    <div className="flex flex-col items-center">
      <SwitchDivider
        change={row}
        from={named(item.account ?? "")}
        actions={actions}
        carries={live ? session?.reset : null}
        logo={listOf()?.find((group) => group.provider === row.toBackend)?.mark}
        // A picked switch that failed isn't at a limit, so it has no automatic one to try again.
        onRetry={session !== null && !session.offline && (pending || item.reason !== "picked") ? () => (pending?.look && pending.account !== undefined ? ask(pending.account) : pending ? go(pending.account, pending.to, pending.auto) : go(undefined, "", true)) : undefined}
      />
      {live && agents === undefined && <ErrorLine error={error} />}
      <SwitchAgentDialog
        to={asking && named(asking.account)}
        connections={asking?.connections}
        onCancel={() => setAsking(null)}
        onConfirm={() => (asking && go(asking.account, named(asking.account)), setAsking(null))}
      />
    </div>
  );
}
