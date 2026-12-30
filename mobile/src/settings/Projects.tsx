// Project settings matching desktop's projects/settings.tsx: name and icon, trust, Default model, Work in,
// Browser profile, Branch prefix, GitHub account, and Remove last, apart.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";
import { baseName } from "../../../app/shared/files";
import { allowedWords, AUTOMATIC_AGENT, followWords, githubWords, loginOf, PROJECT_ICONS, PROJECT_WORDS, savedWorkIn, WORK_IN_WORDS, workInPick, type WorkIn } from "../../../app/shared/projects";
import { INHERIT_ACCOUNT } from "../../../app/shared/accounts";
import { hueOf } from "../../../app/shared/rows";
import { asGroups, fitEffort, type ModelGroup } from "../../../app/shared/session/model";
import { effortLabel, MODEL_WORDS } from "../../../app/shared/session/composer";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { Input } from "../kit";
import { macNow } from "../link";
import { askRemove } from "../lists/actions";
import { Folders } from "../lists/Folders";
import { ProjectBadge } from "../lists/rows";
import { computers, lists, showProject } from "../mac/mac";
import { Chevron, Choice, Page, Row, Section, shown, st, TextSetting, Toggle, useChanges } from "./parts";
import { change } from "./state";
import type { Go } from "./Settings";

const W = PROJECT_WORDS;
// Its colour is its own, beside its icon: Rust saves `--icon tag:<n>` as the colour.
const COLOURS = PROJECT_ICONS.colours.map((label, at) => ({ value: `tag:${at}`, label }));
const ICONS = [
  { value: "", label: "Logo or initials" },
  ...PROJECT_ICONS.emoji.map((emoji) => ({ value: `emoji:${emoji}`, label: emoji })),
];

/** A row that opens This computer to pick a path. */
const Pick = ({ label, onPress }: { label: string; onPress: () => void }) => (
  <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => pressed && st.pressed}>
    <Row label={label}><Chevron /></Row>
  </Pressable>
);

/** The Mac's projects, as its sidebar lists them; a tap opens one's settings, Add project adds another. */
export function Projects({ go }: { go: Go }) {
  const { projects } = useSyncExternalStore(lists.subscribe, lists.get);
  const [adding, setAdding] = useState(false);
  const shownList = projects.filter((each) => !each.removing).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Page title="Projects">
      <Section>
        {shownList.length === 0 ? <Row label="No projects yet" line="Add a folder on your computer, or clone a repository." /> : null}
        {shownList.map((project) => (
          <Pressable key={project.id} accessibilityRole="button" onPress={() => go({ page: "project", id: project.id })} style={({ pressed }) => pressed && st.pressed}>
            <Row icon={<ProjectBadge project={project} />} label={project.name} line={project.folder}>
              <Chevron />
            </Row>
          </Pressable>
        ))}
      </Section>
      <DialogButton size="lg" variant="secondary" title="Add project" onPress={() => setAdding(true)} />
      {adding ? <Folders onClose={() => setAdding(false)} /> : null}
    </Page>
  );
}

/** One project's settings; Rust's project row says each as it lands. */
export function Project({ id }: { id: string }) {
  const { run } = forMac();
  const { projects } = useSyncExternalStore(lists.subscribe, lists.get);
  const project = projects.find((each) => each.id === id);
  const { ask, failed, sheet } = useChanges();
  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready);
  const [groups, setGroups] = useState<ModelGroup[] | null>(null);
  const [pickIcon, setPickIcon] = useState(false);
  const [profiles, setProfiles] = useState<{ list: { id: string; name: string }[]; defaultId: string }>({ list: [], defaultId: "" });
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    void run(["browser", "-", "profiles", "list"]).then((r) => r.ok && setProfiles({ list: r.profiles ?? [], defaultId: String(r.defaultId ?? r.profiles?.[0]?.id ?? "") }));
  }, []);
  useEffect(() => {
    if (!ready) return;
    void run(["models", "--project", id]).then((r) => r.ok && setGroups(asGroups(r.groups)));
  }, [id, ready]);
  // Which of gh's logins can see its repositories, as the desktop's asks on open.
  useEffect(() => void run(["projects", "accounts", id]), [id]);
  if (!project) return <Page title="Project" line="It's no longer on your computer.">{null}</Page>;
  const typed = (key: string, value: string) => (key === "trusted" ? value === "true" : key === "colour" ? Number(value.slice(4)) : value);
  const show = (key: string, value: unknown) => () => {
    const pk = macNow();
    return shown(pk, `project:${id}:${key}`, () => computers.get()[pk]?.projects.find((each) => each.id === id)?.[key as keyof typeof project], (to) => showProject(pk, id, { [key]: to }), value);
  };
  const set = (key: string, what: string, flag: string, value: string, words = value) => ask(key, change(`${project.name}: ${what}`, words, ["projects", "set", id, flag, value]), undefined, show(key, typed(key, value)));
  const allowed = project.allowed ?? [];
  const saveName = () => {
    const next = name?.trim();
    setName(null);
    if (next && next !== project.name) set("name", W.name.label, "--name", next);
  };
  const github = project.github;
  const account = loginOf(github, project.github_account ?? "");
  const followed = loginOf(github, project.follows?.github?.value ?? "");
  const { sees, line } = githubWords(github ?? null, false);
  const logins = github?.logins ?? [];
  const icon = project.icon ?? "";

  // Default model choices: Automatic, plus each usable provider's non-legacy models (matching desktop's DefaultModel).
  const modelOptions = (groups ?? [])
    .filter((g) => !g.unavailable)
    .flatMap((g) =>
      g.models
        .filter((m) => !m.legacy)
        .map((m) => ({
          value: JSON.stringify([g.provider, g.account ?? null, m.id, m.defaultEffort ?? null]),
          provider: g.provider,
          account: g.account ?? null,
          model: m.id,
          // The effort kept for the project, its nearest on the new model.
          effort: fitEffort(project.default_effort, m),
          label: `${m.name} · ${g.short ?? g.label}`,
        })),
    );
  const savedModelValue = project.default_agent
    ? modelOptions.find((o) => o.provider === project.default_agent && o.model === (project.default_model ?? ""))?.value ??
      JSON.stringify([project.default_agent, project.default_account ?? null, project.default_model ?? "", project.default_effort ?? null])
    : INHERIT_ACCOUNT;
  const savedLabel = project.default_agent
    ? [project.default_model || (groups?.find((g) => g.provider === project.default_agent)?.label ?? project.default_agent), project.default_effort].filter(Boolean).join(" · ")
    : AUTOMATIC_AGENT.label;
  const defaultModelChoices = [
    AUTOMATIC_AGENT,
    ...(project.default_agent && !modelOptions.some((o) => o.value === savedModelValue) ? [{ value: savedModelValue, label: savedLabel }] : []),
    ...modelOptions,
  ];
  const savedModel = groups?.find((g) => g.provider === project.default_agent)?.models.find((m) => m.id === project.default_model);
  const savedEffort = savedModel ? fitEffort(project.default_effort, savedModel) : null;
  const saveDefaultEffort = (effort: string) => ask(
    "default_model",
    change(`${project.name}: ${MODEL_WORDS.effort}`, effortLabel(effort), ["projects", "set", id, "--default-agent", JSON.stringify([project.default_agent, project.default_account ?? null]), "--default-model", JSON.stringify([project.default_model, effort])]),
    (reply) => showProject(macNow(), id, { default_effort: reply.project.default_effort }),
  );
  const saveDefaultModel = (value: string) => {
    const pk = macNow();
    if (value === INHERIT_ACCOUNT) {
      ask("default_model", change(`${project.name}: ${W.defaultModel.label}`, AUTOMATIC_AGENT.label, ["projects", "set", id, "--default-agent", "null"]), (reply) =>
        showProject(pk, id, { default_agent: reply.project.default_agent, default_account: reply.project.default_account, default_model: reply.project.default_model, default_effort: reply.project.default_effort }));
      return;
    }
    const picked = modelOptions.find((o) => o.value === value);
    if (!picked) return;
    ask(
      "default_model",
      change(`${project.name}: ${W.defaultModel.label}`, picked.label, ["projects", "set", id, "--default-agent", JSON.stringify([picked.provider, picked.account]), "--default-model", JSON.stringify([picked.model, picked.effort])]),
      (reply) => showProject(pk, id, { default_agent: reply.project.default_agent, default_account: reply.project.default_account, default_model: reply.project.default_model, default_effort: reply.project.default_effort }),
    );
  };

  const workIn = savedWorkIn(project);
  const workInOptions: { value: WorkIn; label: string }[] = [
    { value: "worktree", label: WORK_IN_WORDS.worktree },
    { value: "local", label: WORK_IN_WORDS.local },
    ...(workIn.workIn === "existing" && workIn.worktree ? [{ value: "existing" as const, label: `${WORK_IN_WORDS.existing} (${baseName(workIn.worktree)})` }] : []),
  ];
  const saveWorkIn = (next: WorkIn) => {
    const picked = workInPick(project, undefined, next);
    if (!picked) return;
    const pk = macNow();
    ask("work_in", change(`${project.name}: ${W.workIn.label}`, WORK_IN_WORDS[next], ["projects", "set", id, "--work-in", picked.arg]), () => showProject(pk, id, picked.change));
  };

  const activeProfile = profiles.list.some((p) => p.id === project.browser_profile) ? project.browser_profile! : "";
  const followedProfile = project.follows?.browser?.value ?? profiles.defaultId;
  const profileChoices = [
    { value: "", label: `${profiles.list.find((p) => p.id === followedProfile)?.name ?? ""} · ${followWords(project.follows?.browser)}` },
    ...profiles.list.map((p) => ({ value: p.id, label: p.name })),
  ];
  const followedAccount = followed ? `${followed} · ${followWords(project.follows?.github)}` : "None found";
  return (
    <Page title={project.name}>
      <Section aside="What the sidebar calls it, and its icon there.">
        <View style={st.rowBox}>
          <Input bare label={W.name.label} value={name ?? project.name} icon={<ProjectBadge project={project} />} error={failed.name} returnKeyType="done" onChange={setName} onBlur={saveName} onSubmitEditing={saveName} />
        </View>
        <Row label="Colour" error={failed.colour}>
          <Choice label="Colour" value={`tag:${project.colour ?? hueOf(project.name, PROJECT_ICONS.colours.length)}`} options={COLOURS} onChange={(v) => set("colour", "Colour", "--icon", v, COLOURS.find((each) => each.value === v)?.label ?? v)} />
        </Row>
        <Row label="Icon" error={failed.icon}>
          <Choice label="Icon" value={icon} options={ICONS.some((each) => each.value === icon) ? ICONS : [...ICONS, { value: icon, label: icon.startsWith("image:") ? "Your image" : icon.replace(/^emoji:/, "") }]} onChange={(v) => set("icon", "Icon", "--icon", v, ICONS.find((each) => each.value === v)?.label ?? v)} />
        </Row>
        <Pick label="Use an image from your computer" onPress={() => setPickIcon(true)} />
      </Section>
      <Section title="Chats">
        <Row label={W.trust.label} line={W.trust.line} error={failed.trusted}>
          <Toggle label={W.trust.label} on={project.trusted === true} onChange={(on) => set("trusted", W.trust.label, "--trusted", String(on), on ? "On" : "Off")} />
        </Row>
        <Row label={W.defaultModel.label} line={W.defaultModel.line} error={failed.default_model}>
          <Choice label={W.defaultModel.label} value={savedModelValue} options={defaultModelChoices} disabled={!ready || !groups} onChange={saveDefaultModel} />
        </Row>
        {savedModel && savedEffort ? (
          <Row label={MODEL_WORDS.effort}>
            <Choice label={MODEL_WORDS.effort} value={savedEffort} options={savedModel.efforts.map((each) => ({ value: each, label: effortLabel(each) }))} disabled={!ready} onChange={saveDefaultEffort} />
          </Row>
        ) : null}
        {project.kind !== "folder" ? (
          <Row label={W.workIn.label} line={W.workIn.line} error={failed.work_in}>
            <Choice label={W.workIn.label} value={workIn.workIn} options={workInOptions} onChange={saveWorkIn} />
          </Row>
        ) : null}
        {profiles.list.length > 0 ? (
          <Row label={W.browserProfile.label} line={W.browserProfile.line} error={failed.browser_profile}>
            <Choice label={W.browserProfile.label} value={activeProfile} options={profileChoices} onChange={(v) => set("browser_profile", W.browserProfile.label, "--browser-profile", v, profileChoices.find((p) => p.value === v)?.label ?? v)} />
          </Row>
        ) : null}
        <TextSetting of={`project/${id}`} label={W.branchPrefix.label} line={W.branchPrefix.line} placeholder={W.branchPrefix.none} value={project.branch_prefix ?? ""} error={failed.branch_prefix} onSave={(v) => set("branch_prefix", W.branchPrefix.label, "--branch-prefix", v.trim(), v.trim() || W.branchPrefix.none)} />
        {github?.github || account ? (
          <Row label={W.github.label} line={line} error={failed.github_account}>
            <Choice
              label={W.github.label}
              value={account}
              options={[{ value: "", label: followedAccount }, ...(account && !logins.some((each) => each.login === account) ? [{ value: account, label: account, hint: "Not signed in to gh" }] : []), ...logins.map((each) => ({ value: each.login, label: each.login, hint: sees(each.sees) }))]}
              onChange={(login) => set("github_account", W.github.label, "--github-account", login, login || followedAccount)}
            />
          </Row>
        ) : null}
      </Section>
      <Section title={W.allowed.label} aside={W.allowed.line}>
        {allowed.length === 0 ? <Row label={W.allowed.none} /> : null}
        {allowed.map((each) => {
          const words = allowedWords(project, each);
          const key = `allowed:${each.id}`;
          return (
            <Row key={each.id} label={words} error={failed[key]}>
              <DialogButton title="Remove" variant="secondary" size="sm" onPress={() => ask(key, change(`${project.name}: ${W.allowed.label}`, `Remove ${words}`, ["projects", "set", id, "--disallow", each.id]), undefined, show("allowed", allowed.filter((of) => of !== each)))} />
            </Row>
          );
        })}
      </Section>
      <Section>
        <Row label={W.remove.label} line={W.remove.line(project.kind === "folder")}>
          <DialogButton title="Remove…" variant="destructive" size="sm" onPress={() => void askRemove(project, macNow())} />
        </Row>
      </Section>
      {pickIcon ? <Folders title="This computer" initial="~" files onClose={() => setPickIcon(false)} onPick={(path) => {
        setPickIcon(false);
        set("icon", "Icon", "--icon", `image:${path}`, baseName(path));
      }} /> : null}
      {sheet}
    </Page>
  );
}
