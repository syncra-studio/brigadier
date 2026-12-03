// Project settings: the phone's few from the desktop's (projects/settings.tsx), in iOS Settings' look: its name and icon,
// trust, browser profile and GitHub account, and Remove last, apart. Folder, branch prefix, secret files and scripts stay on the computer.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";
import { baseName } from "../../../app/shared/files";
import { githubWords, PROJECT_ICONS, PROJECT_WORDS } from "../../../app/shared/projects";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { Input } from "../kit";
import { macNow } from "../link";
import { askRemove } from "../lists/actions";
import { Folders } from "../lists/Folders";
import { ProjectBadge } from "../lists/rows";
import { computers, lists, showProject } from "../mac/mac";
import { Chevron, Choice, Page, Row, Section, shown, st, Toggle, useChanges } from "./parts";
import { change } from "./state";
import type { Go } from "./Settings";

const W = PROJECT_WORDS;
const ICONS = [
  { value: "", label: "Logo or initials" },
  ...PROJECT_ICONS.colours.map((label, at) => ({ value: `tag:${at}`, label })),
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
  const shown = projects.filter((each) => !each.removing).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Page title="Projects">
      <Section>
        {shown.length === 0 ? <Row label="No projects yet" line="Add a folder on your computer, or clone a repository." /> : null}
        {shown.map((project) => (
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
  const [pickIcon, setPickIcon] = useState(false);
  const [profiles, setProfiles] = useState<{ id: string; name: string }[]>([]);
  const [name, setName] = useState<string | null>(null);
  useEffect(() => void run(["browser", "-", "profiles", "list"]).then((r) => r.ok && setProfiles(r.profiles ?? [])), []);
  // Which of gh's logins can see its repositories, as the desktop's asks on open.
  useEffect(() => void run(["projects", "accounts", id]), [id]);
  if (!project) return <Page title="Project" line="It's no longer on your computer.">{null}</Page>;
  // Shown at once in the project's own type for it, till Rust's row says [D98].
  const typed = (key: string, value: string) => (key === "trusted" ? value === "true" : value);
  // Shown at once, as `shown`; the next list push says either way.
  const show = (key: string, value: unknown) => () => {
    const pk = macNow();
    return shown(pk, `project:${id}:${key}`, () => computers.get()[pk]?.projects.find((each) => each.id === id)?.[key as keyof typeof project], (to) => showProject(pk, id, { [key]: to }), value);
  };
  const set = (key: string, what: string, flag: string, value: string, words = value) => ask(key, change(`${project.name}: ${what}`, words, ["projects", "set", id, flag, value]), undefined, show(key, typed(key, value)));
  const saveName = () => {
    const next = name?.trim();
    setName(null);
    if (next && next !== project.name) set("name", W.name.label, "--name", next);
  };
  const github = project.github;
  const account = project.github_account ?? "";
  const { sees, line } = githubWords(github ?? null, false);
  const logins = github?.logins ?? [];
  const icon = project.icon ?? "";
  return (
    <Page title={project.name}>
      <Section aside="What the sidebar calls it, and its icon there.">
        <View style={st.rowBox}>
          <Input bare label={W.name.label} value={name ?? project.name} icon={<ProjectBadge project={project} />} error={failed.name} returnKeyType="done" onChange={setName} onBlur={saveName} onSubmitEditing={saveName} />
        </View>
        <Row label="Icon" error={failed.icon}>
          <Choice label="Icon" value={icon} options={ICONS.some((each) => each.value === icon) ? ICONS : [...ICONS, { value: icon, label: icon.startsWith("image:") ? "Your image" : icon.replace(/^emoji:/, "") }]} onChange={(v) => set("icon", "Icon", "--icon", v, ICONS.find((each) => each.value === v)?.label ?? v)} />
        </Row>
        <Pick label="Use an image from your computer" onPress={() => setPickIcon(true)} />
      </Section>
      <Section title="Sessions">
        <Row label={W.trust.label} line={W.trust.line} error={failed.trusted}>
          <Toggle label={W.trust.label} on={project.trusted === true} onChange={(on) => set("trusted", W.trust.label, "--trusted", String(on), on ? "On" : "Off")} />
        </Row>
        <Row label={W.browserProfile.label} line={W.browserProfile.line} error={failed.browser_profile}>
          <Choice label={W.browserProfile.label} value={profiles.some((p) => p.id === project.browser_profile) ? project.browser_profile! : ""} options={[{ value: "", label: "Default" }, ...profiles.map((p) => ({ value: p.id, label: p.name }))]} onChange={(v) => set("browser_profile", W.browserProfile.label, "--browser-profile", v, profiles.find((p) => p.id === v)?.name ?? "Default")} />
        </Row>
        {github?.github || account ? (
          <Row label={W.github.label} line={line} error={failed.github_account}>
            <Choice
              label={W.github.label}
              value={account}
              options={[...(account && !logins.some((each) => each.login === account) ? [{ value: account, label: account, hint: "Not signed in to gh" }] : []), ...logins.map((each) => ({ value: each.login, label: each.login, hint: sees(each.sees) }))]}
              onChange={(login) => set("github_account", W.github.label, "--github-account", login)}
            />
          </Row>
        ) : null}
      </Section>
      {/* Apart, last: nothing above it can lose anything [D782]. */}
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
