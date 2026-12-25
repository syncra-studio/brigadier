// An agent's accounts on its page, matching desktop's accounts/account-rows.tsx: the computer's own login while signed
// in and each added account, masked email, plan and active usage; actions offer Make default, Sign in, Rename and Remove/Disconnect.
import { askText } from "../ask";
import { useState } from "react";
import { Pressable, Text } from "react-native";
import { type Account, accountName, ADD_LOGIN, accountSource, activeLimits, type Agent, cantRun, DEFAULT, fullUntil, isBurned, hasEmail, inUseOf, limitsOf, maskEmails, OWN_LOGIN, planName, resetsWords, type SwitchAgent, SWITCH_ASKS } from "../../../app/shared/accounts";
import { renamed, signInLine, titleOf, usable } from "../../../app/shared/accounts-ui";
import { DotsHorizontal, Eye, EyeOff } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { color } from "../theme";
import { forMac } from "../compose/state";
import { MenuItem, MenuSheet } from "../sheets/Sheet";
import { Row, Section, st, UsageText, type useChanges } from "./parts";
import { change } from "./state";
import { SetupBlock, SIZE } from "./Setup";

/** Its row's line, as desktop's account-row says it: the email under a given name, its sign-in or plan, its source. */
function lineOf(account: Account, label: string, show: (text: string) => string, home?: string): string {
  const c = account.check;
  const state = signInLine(account, label);
  if (c.profile_unavailable) return state.words ?? "";
  const line = [!state.bare && renamed(account) && c.email ? show(c.email) : null, usable(account) && c.plan ? `${planName(c.plan)} plan` : state.words];
  if ((account.id === "" || account.own_login) && titleOf(account, show) !== OWN_LOGIN) line.push(OWN_LOGIN);
  if (account.external) line.push(accountSource(account, home));
  return line.filter(Boolean).join(" · ");
}

export function Accounts({ agent, mine, changes, onChanged, onSignIn }: { agent: Agent; mine: SwitchAgent | undefined; changes: ReturnType<typeof useChanges>; onChanged: () => void; onSignIn: () => void }) {
  const { run } = forMac();
  const { ask, failed, busy } = changes;
  const [menu, setMenu] = useState<Account | null>(null);
  const [next, setNext] = useState<(() => void) | null>(null);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const kept = mine?.accounts;
  const own = (id: string, name: string, signedIn: boolean | undefined): Account => ({ id, name, check: { installed: Boolean(agent.path), signed_in: signedIn }, limited_until: null, sign_in: null });
  const rows = (kept?.list ?? (agent.logins?.length ? agent.logins.map((login) => own(`login:${login}`, login, true)) : [own("", "", agent.signed_in)])).filter((each) => each.id !== "" || each.check.signed_in === true);
  const anySignedIn = rows.some((each) => each.check.signed_in === true);
  const add = anySignedIn ? `Add another ${agent.label} account` : `Add ${/^[aeiou]/i.test(agent.label) ? "an" : "a"} ${agent.label} account`;
  const name = agent.label;
  const pick = (then: () => void) => (setNext(() => then), setMenu(null));
  const use = (account: Account) => ask(account.id, change(`${name}: new chats start on`, titleOf(account), ["accounts", "use", agent.name, account.id]), onChanged);
  const signIn = (account: Account) => ask(account.id, { title: `Sign in to ${name} on your computer?`, body: `${name}'s sign-in opens on your computer; where it gives a code, it shows here.`, shown: titleOf(account), args: ["setup", agent.name, "sign-in", "--account", account.id, ...SIZE] }, onChanged);
  const rename = (account: Account) =>
    askText("Name this account", account.name).then((named) => named !== null && ask(account.id, change(`${name} account's name`, named.trim() || "Its own name", ["accounts", "rename", agent.name, account.id, named.trim()]), onChanged));
  // The computer's login ("") is named by its agent, and only leaves Brigadier; a row it's merged into takes it too.
  const removing = (account: Account) => ["accounts", "remove", account.id, ...(account.id ? (account.own_login ? ["--login"] : []) : ["--agent", agent.name])];
  const remove = (account: Account) =>
    void run([...removing(account), "--check"]).then((reply) => {
      const chats = reply.ok ? reply.chats : null;
      const body = account.id ? SWITCH_ASKS.remove(name, account.check.kept_apart, chats, account.external, kept?.login_removed || account.own_login) : SWITCH_ASKS.removeLogin(name, chats);
      ask(account.id, { destructive: true, title: SWITCH_ASKS.removeTitle(titleOf(account)), body, shown: titleOf(account), args: removing(account), confirm: account.external ? "Disconnect" : "Remove" }, onChanged);
    });
  const now = Date.now();
  const nowIn = inUseOf(mine);
  const chosen = kept?.list.find((each) => each.id === kept.use);
  const moved = Boolean(chosen && nowIn && nowIn.id !== chosen.id);
  const full = moved && isBurned(chosen, now) && !cantRun(chosen, now);
  const fullTill = full ? fullUntil(chosen, now) : null;
  const singleUsage = !kept && mine?.usage ? activeLimits(mine.usage, now) : [];
  return (
    <>
      <Section title="Accounts" aside={kept ? DEFAULT.aside : undefined}>
        {kept?.note ? <Row label={kept.note} /> : null}
        {rows.map((account) => {
          const synthetic = account.id.startsWith("login:");
          const isChosen = !synthetic && account.id === chosen?.id;
          const note = !moved || !chosen || !nowIn ? null : isChosen ? DEFAULT.away(full, fullTill === null ? null : resetsWords(fullTill, now), accountName(nowIn)) : account.id === nowIn.id ? DEFAULT.here(full ? accountName(chosen) : null) : null;
          const limited = account.limited_until !== null && now < account.limited_until;
          const cant = cantRun(account, now);
          const limits = !cant && account.check.signed_in === true ? activeLimits(limitsOf(account), now) : [];
          const key = account.id || account.name;
          const open = revealed.has(key);
          const show = (text: string) => (open ? text : maskEmails(text));
          const reveal = () => setRevealed((all) => { const next = new Set(all); if (!next.delete(key)) next.add(key); return next; });
          return (
            <Row
              key={key}
              label={titleOf(account, show)}
              line={[lineOf(account, name, show, kept?.home), synthetic ? "Connected" : null, isChosen ? DEFAULT.badge : null, cant ?? (limited ? "Hit its limit" : null)].filter(Boolean).join(" · ")}
              error={failed[account.id]}
              below={
                <>
                  {note ? <Text style={[st.rowLine, { color: color.mutedForeground }]}>{note}</Text> : null}
                  {limits.map((limit) => <UsageText key={limit.name} limit={limit} suffix={limit.resets !== null ? ` · ${resetsWords(limit.resets, now)}` : ""} />)}
                  {kept && account.id ? <SetupBlock agent={agent} run={account.sign_in} account={account.id} changes={changes} onChanged={onChanged} onRetry={() => signIn(account)} /> : null}
                </>
              }
            >
              {hasEmail(account.name) || account.check.email ? (
                <Pressable accessibilityRole="button" accessibilityLabel={open ? "Hide email" : "Show email"} accessibilityState={{ selected: open }} hitSlop={12} onPress={reveal}>
                  {open ? <EyeOff width={20} height={20} color={color.link} /> : <Eye width={20} height={20} color={color.link} />}
                </Pressable>
              ) : null}
              {kept ? (
                <Pressable accessibilityRole="button" accessibilityLabel={`${titleOf(account)}, actions`} hitSlop={12} onPress={() => setMenu(account)}>
                  <DotsHorizontal width={22} height={22} color={color.link} />
                </Pressable>
              ) : null}
            </Row>
          );
        })}
        {singleUsage.length > 0 ? (
          <Row label="Usage" below={<>{singleUsage.map((limit) => <UsageText key={limit.name} limit={limit} suffix={limit.resets !== null ? ` · ${resetsWords(limit.resets, now)}` : ""} />)}</>} />
        ) : null}
        <Row key="add" label={add} error={failed.add} below={!kept ? <SetupBlock agent={agent} run={agent.setup?.action === "sign-in" ? agent.setup : null} changes={changes} onChanged={onChanged} /> : null}>
          <DialogButton
            title="Add"
            variant="soft"
            size="sm"
            disabled={!agent.path}
            busy={Boolean(busy.add)}
            onPress={() => (kept ? ask("add", { title: `Add a ${name} account on your computer?`, body: `${name}'s sign-in for it opens on your computer; where it gives a code, it shows here.`, shown: add, args: ["accounts", "add", agent.name, ...SIZE] }, onChanged) : onSignIn())}
          />
        </Row>
        {kept?.login_removed ? (
          <Row key="login" label={ADD_LOGIN} error={failed.login}>
            <DialogButton
              title="Add"
              variant="soft"
              size="sm"
              busy={Boolean(busy.login)}
              onPress={() => ask("login", { title: `${ADD_LOGIN}?`, body: `${name}'s own login on your computer goes back on the list, and new work may start on it.`, shown: ADD_LOGIN, args: ["accounts", "add", agent.name, "--login"] }, onChanged)}
            />
          </Row>
        ) : null}
      </Section>
      <MenuSheet visible={menu !== null} onClose={() => setMenu(null)} onDismiss={() => (next?.(), setNext(null))}>
        {menu && menu.id !== (kept?.use ?? "") && usable(menu) ? <MenuItem title={DEFAULT.make} onPress={() => pick(() => use(menu))} /> : null}
        {menu?.id && !menu.external ? <MenuItem title={menu.check.signed_in === true ? "Sign in again" : "Sign in"} onPress={() => pick(() => signIn(menu))} /> : null}
        {menu ? <MenuItem title="Rename" onPress={() => pick(() => rename(menu))} /> : null}
        {menu ? <MenuItem title={menu.external ? "Disconnect" : "Remove"} onPress={() => pick(() => remove(menu))} /> : null}
      </MenuSheet>
    </>
  );
}
