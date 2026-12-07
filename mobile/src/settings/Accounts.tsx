// An agent's accounts on its page, as the desktop's accounts/account-rows.tsx: the
// computer's own login while signed in and each added account, its email masked, its plan and usage; a tap offers Use,
// Sign in, Rename and Remove; then Add. Each change signed with no prompt; Remove asks first, as on the desktop.
import { askText } from "../ask";
import { useState } from "react";
import { Pressable } from "react-native";
import { type Account, accountName, type Agent, byModel, IN_USE, inUseOf, maskEmails, nowOn, OWN_LOGIN, PICK_FULL, planName, PROFILE_UNAVAILABLE, resetsWords, type SwitchAgent, SWITCH_ASKS } from "../../../app/shared/accounts";
import { DotsHorizontal } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { color } from "../theme";
import { forMac } from "../compose/state";
import { MenuItem, MenuSheet } from "../sheets/Sheet";
import { Row, Section, UsageText, type useChanges } from "./parts";
import { change } from "./state";
import { SetupBlock, SIZE } from "./Setup";

/** An account's title, as the desktop's row names it: its name, else its email masked, else whose it is. */
const titleOf = (account: Account) => {
  const email = account.check.email ?? null;
  return account.name && account.name !== email ? maskEmails(account.name) : email ? maskEmails(email) : account.id === "" ? OWN_LOGIN : "New account";
};

function lineOf(account: Account, label: string): string {
  const c = account.check;
  if (c.profile_unavailable) return PROFILE_UNAVAILABLE;
  const line: string[] = [];
  if (!c.installed) line.push(`${label} isn't installed`);
  else {
    if (account.name && c.email && account.name !== c.email) line.push(maskEmails(c.email));
    if (account.sign_in?.running) line.push("Signing in…");
    else if (c.signed_in !== true) line.push(c.error ? "Couldn't check its sign-in" : account.external ? "Sign in from your terminal" : "Not signed in");
    else if (c.kept_apart === false) line.push(`${c.how} · this sign-in kind isn't kept apart, so it's never used`);
    else if (c.plan) line.push(`${planName(c.plan)} plan`);
  }
  if ((account.id === "" || account.own_login) && titleOf(account) !== OWN_LOGIN) line.push(OWN_LOGIN);
  if (account.external) line.push("Linked profile");
  return line.join(" · ");
}

export function Accounts({ agent, mine, changes, onChanged, onSignIn }: { agent: Agent; mine: SwitchAgent | undefined; changes: ReturnType<typeof useChanges>; onChanged: () => void; onSignIn: () => void }) {
  const { run } = forMac();
  const { ask, failed } = changes;
  const [menu, setMenu] = useState<Account | null>(null);
  const [next, setNext] = useState<(() => void) | null>(null);
  const kept = mine?.accounts;
  const own = (name: string, signedIn: boolean | undefined): Account => ({ id: "", name, check: { installed: Boolean(agent.path), signed_in: signedIn }, limited_until: null, sign_in: null });
  const rows = (kept?.list ?? (agent.logins?.length ? agent.logins.map((login) => own(login, true)) : [own("", agent.signed_in)])).filter((each) => each.id !== "" || each.check.signed_in === true);
  const anySignedIn = rows.some((each) => each.check.signed_in === true);
  const add = anySignedIn ? `Add another ${agent.label} account` : `Add ${/^[aeiou]/i.test(agent.label) ? "an" : "a"} ${agent.label} account`;
  const name = agent.label;
  const pick = (then: () => void) => (setNext(() => then), setMenu(null));
  const use = (account: Account) => ask(account.id, change(`${name}: new sessions start on`, titleOf(account), ["accounts", "use", agent.name, account.id]), onChanged);
  const signIn = (account: Account) => ask(account.id, { title: `Sign in to ${name} on your computer?`, body: `${name}'s sign-in opens on your computer; where it gives a code, it shows here.`, shown: titleOf(account), args: ["setup", agent.name, "sign-in", "--account", account.id, ...SIZE] }, onChanged);
  const rename = (account: Account) =>
    askText("Name this account", account.name).then((named) => named !== null && ask(account.id, change(`${name} account's name`, named.trim() || "Its own name", ["accounts", "rename", agent.name, account.id, named.trim()]), onChanged));
  const remove = (account: Account) =>
    void run(["accounts", "remove", account.id, "--check"]).then((reply) =>
      ask(account.id, { destructive: true, title: SWITCH_ASKS.removeTitle(titleOf(account)), body: SWITCH_ASKS.remove(name, account.check.kept_apart, reply.ok ? reply.chats : null, account.external), shown: titleOf(account), args: ["accounts", "remove", account.id], confirm: "Remove" }, onChanged),
    );
  const now = Date.now();
  const nowIn = inUseOf(mine);
  return (
    <>
      <Section title="Accounts" aside={kept ? "Usage refreshes every few minutes" : undefined}>
        {kept?.note ? <Row label={kept.note} /> : null}
        {rows.map((account) => {
          const inUse = account.id === (nowOn(mine) ?? "");
          const full = !inUse && account.id === (kept?.use ?? "") && account.check.signed_in === true;
          const limited = account.limited_until !== null && now < account.limited_until;
          const limits = account.check.signed_in === true ? (account.check.usage ?? []) : [];
          return (
            <Row
              key={account.id || account.name}
              label={titleOf(account)}
              line={[lineOf(account, name), inUse && (!account.external || account.check.signed_in === true && account.check.kept_apart !== false) ? IN_USE.line(byModel(mine)) : null, full ? PICK_FULL.line(nowIn ? accountName(nowIn) : OWN_LOGIN) : null, limited ? "Hit its limit" : null].filter(Boolean).join(" · ")}
              error={failed[account.id]}
              below={
                <>
                  {limits.map((limit) => <UsageText key={limit.name} limit={limit} suffix={limit.resets !== null ? ` · ${resetsWords(limit.resets, now)}` : ""} />)}
                  {kept && account.id ? <SetupBlock agent={agent} run={account.sign_in} account={account.id} changes={changes} onChanged={onChanged} onRetry={() => signIn(account)} /> : null}
                </>
              }
            >
              {/* The login's actions are only Use: there while it isn't the pick, in use or not. */}
              {kept && (account.id || account.id !== kept.use) ? (
                <Pressable accessibilityRole="button" accessibilityLabel={`${titleOf(account)}, actions`} hitSlop={12} onPress={() => setMenu(account)}>
                  <DotsHorizontal width={22} height={22} color={color.link} />
                </Pressable>
              ) : null}
            </Row>
          );
        })}
        <Row key="add" label={add} error={failed.add} below={!kept ? <SetupBlock agent={agent} run={agent.setup?.action === "sign-in" ? agent.setup : null} changes={changes} onChanged={onChanged} /> : null}>
          <DialogButton
            title="Add"
            variant="soft"
            size="sm"
            disabled={!agent.path}
            onPress={() => (kept ? ask("add", { title: `Add a ${name} account on your computer?`, body: `${name}'s sign-in for it opens on your computer; where it gives a code, it shows here.`, shown: add, args: ["accounts", "add", agent.name, ...SIZE] }, onChanged) : onSignIn())}
          />
        </Row>
      </Section>
      <MenuSheet visible={menu !== null} onClose={() => setMenu(null)} onDismiss={() => (next?.(), setNext(null))}>
        {menu && !(menu.id === (kept?.use ?? "")) && menu.check.signed_in === true && menu.check.kept_apart !== false ? <MenuItem title="Use" onPress={() => pick(() => use(menu))} /> : null}
        {menu?.id && !menu.external ? <MenuItem title={menu.check.signed_in === true ? "Sign in again" : "Sign in"} onPress={() => pick(() => signIn(menu))} /> : null}
        {menu ? <MenuItem title="Rename" onPress={() => pick(() => rename(menu))} /> : null}
        {menu?.id ? <MenuItem title="Remove" onPress={() => pick(() => remove(menu))} /> : null}
      </MenuSheet>
    </>
  );
}
