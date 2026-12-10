// This computer browser, shared by Add project, Clone, project paths and skill folders. As Add project it is the
// desktop's (projects/add-project.tsx, onboarding/sources.tsx): a folder added as it is, or a repository cloned into one,
// each with the commands the desktop runs; then on to a chat in it, or another.
import { Skeleton, Spinning } from "../Loader";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Modal, Pressable, View } from "react-native";
import type { Frame } from "../../../app/shared/client";
import { baseName, dirName, FILES_WORDS } from "../../../app/shared/files";
import { cloneUrl, folderFromUrl, folderProblem, SHORTHAND } from "../../../app/shared/projects";
import { newProjectId, type Project } from "../../../app/shared/rows";
import { Folder } from "../../../app/ui/src/icons";
import { signed } from "../act/act";
import { DialogButton } from "../Button";
import { Input, Segmented } from "../kit";
import { ask } from "../link";
import { lists } from "../mac/mac";
import { refusal } from "../powers/powers";
import { Chevron, Choice, Page, Pushed, Row, Section, SheetBar, st } from "../settings/parts";
import { color } from "../theme";
import { ProjectBadge } from "./rows";

type Entry = { name: string; folder: boolean; path: string };
type Browsed = { path: string; up: string | null; entries: Entry[]; truncated: boolean };
type Made = { id: string; name: string; folder: string };

/** Where most of your projects are, where the desktop's clones go by default [D627]; else home. */
const usual = (projects: readonly Project[]) => {
  const count = new Map<string, number>();
  for (const { folder } of projects) count.set(dirName(folder), (count.get(dirName(folder)) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] || "~";
};
const icon = <Folder width={20} height={20} color={color.mutedForeground} />;

export function Folders({ onClose, onPick, onStart, files = false, title = "Add project", initial }: { onClose: () => void; onPick?: (path: string) => void; onStart?: (project: Project) => void; files?: boolean; title?: string; initial?: string }) {
  const { projects } = useSyncExternalStore(lists.subscribe, lists.get);
  const [path, setPath] = useState(() => initial ?? (onPick ? "~" : usual(projects)));
  const [tries, setTries] = useState(0);
  const [read, setRead] = useState<Browsed | { error: string } | null>(null);
  // The folder before stays shown while the next one is read, so a tap doesn't blank the sheet.
  const [reading, setReading] = useState(true);
  const [mode, setMode] = useState<"folder" | "clone">("folder");
  const [repo, setRepo] = useState("");
  const [named, setNamed] = useState<string | null>(null);
  const [account, setAccount] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ at: string; error: string } | null>(null);
  const [done, setDone] = useState<Made | null>(null);
  const liveRef = useRef(true);
  useEffect(() => () => { liveRef.current = false; }, []);
  useEffect(() => {
    let live = true;
    setReading(true);
    const got = (now: Browsed | { error: string }) => live && (setRead(now), setReading(false));
    void ask({ op: "browse", path }).then(
      (reply) => got(reply.ok ? (reply as Browsed) : { error: refusal(reply) }),
      () => got({ error: "The connection was lost." }),
    );
    return () => void (live = false);
  }, [path, tries]);

  const ok = read && !("error" in read) ? read : null;
  const here = ok ? { name: baseName(ok.path) || ok.path, path: ok.path } : null;
  const listed = ok ? ok.entries.filter((entry) => entry.folder || files) : [];
  const projectAt = (at: string) => projects.find((each) => each.folder === at && !each.removing);
  // gh's logins as the projects last read them: GitHub's accounts the desktop clones with [D625].
  const logins = [...new Set(projects.flatMap((each) => each.github?.logins.map((one) => one.login) ?? []))];
  const by = logins.includes(account) ? account : (logins[0] ?? "");
  const from = repo.trim();
  const github = SHORTHAND.test(from) && logins.length > 0;
  const folder = (named ?? folderFromUrl(from)).trim();
  const sep = here?.path.includes("\\") ? "\\" : "/";
  const dest = here ? `${here.path.replace(/[\\/]+$/, "")}${sep}${folder}` : "";

  const took = (at: string, made: Made) => (reply: Frame) => {
    if (!liveRef.current) return;
    setBusy(null);
    if (reply.ok) setDone({ ...made, name: reply.project?.name ?? made.name });
    else setFailed({ at, error: refusal(reply) });
  };
  const add = (at: string) => {
    if (busy) return;
    const id = newProjectId();
    setBusy(at);
    setFailed(null);
    void signed(["projects", "add", at, "--id", id]).then(took(at, { id, name: baseName(at), folder: at }));
  };
  const clone = () => {
    if (!here || busy || !from) return;
    const problem = folderProblem(folder);
    if (problem) return setFailed({ at: "clone", error: problem });
    const id = newProjectId();
    setBusy("clone");
    setFailed(null);
    // An owner/name through gh with the account picked, as the desktop's list; anything else by its address.
    const how = github ? [from.replace(/\.git$/, ""), "--github", ...(by ? ["--account", by] : [])] : [cloneUrl(from)];
    void signed(["projects", "clone", how[0]!, "--to", dest, ...how.slice(1), "--id", id]).then(took("clone", { id, name: folder, folder: dest }));
  };
  const errorAt = (at: string) => (failed?.at === at ? failed.error : null);

  if (done) {
    const made = projects.find((each) => each.id === done.id);
    return (
      <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
        <Pushed.Provider value={false}><View style={st.page}>
          <SheetBar title={title} onClose={onClose} />
          <Page title={title}>
            <Section aside="It's in your sidebar now, on your computer and here.">
              <Row icon={made ? <ProjectBadge project={made} /> : icon} label={`Added ${done.name}`} line={done.folder} />
            </Section>
            {made && onStart ? <DialogButton size="lg" title={`Start a chat in ${made.name}`} onPress={() => onStart(made)} /> : null}
            <DialogButton size="lg" variant="secondary" title="Add another" onPress={() => (setDone(null), setRepo(""), setNamed(null))} />
            <DialogButton size="lg" variant="ghost" title="Done" onPress={onClose} />
          </Page>
        </View></Pushed.Provider>
      </Modal>
    );
  }

  // A folder's own action at its row's end: Choose for a picker, else Add, or nothing once it's a project.
  const action = (at: string) =>
    onPick ? <DialogButton title="Choose" variant="soft" size="sm" onPress={() => onPick(at)} />
    : projectAt(at) || mode === "clone" ? null
    : <DialogButton title="Add" variant="soft" size="sm" busy={busy === at} disabled={busy !== null} onPress={() => add(at)} />;
  const current = here && projectAt(here.path);
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      {/* A sheet over Settings: its page starts under its own bar, not a pushed one. */}
      <Pushed.Provider value={false}><View style={st.page}>
        <SheetBar title={title} onBack={ok?.up ? () => setPath(ok.up!) : undefined} onClose={onClose} />
        <Page title={title}>
          {reading ? read ? <Spinning words="Reading folder…" /> : <Skeleton words="Reading folder…" /> : null}
          {onPick ? null : <Segmented label="Add project from" value={mode} options={[{ value: "folder", label: "A folder" }, { value: "clone", label: "Clone a repository" }]} onChange={(next) => (setMode(next), setFailed(null))} />}
          {here && mode === "folder" ? (
            <Section title="This folder" aside={onPick || current ? undefined : "Add it as it is, or open one below."}>
              <Row icon={icon} label={here.name} line={current ? "Already a project" : here.path} error={errorAt(here.path)}>
                {onPick ? <DialogButton title="Choose" size="sm" onPress={() => onPick(here.path)} />
                : current ? (onStart ? <DialogButton title="New chat" variant="soft" size="sm" onPress={() => onStart(current)} /> : null)
                : <DialogButton title={`Add ${here.name}`} size="sm" busy={busy === here.path} disabled={busy !== null} onPress={() => add(here.path)} />}
              </Row>
            </Section>
          ) : null}
          {here && mode === "clone" ? (
            <>
              <Section title="Repository" aside="A URL, or owner/name on GitHub.">
                <View style={st.rowBox}>
                  <Input bare label="URL or owner/name" value={repo} error={errorAt("clone")} autoCapitalize="none" autoCorrect={false} keyboardType="url" returnKeyType="go" onSubmitEditing={clone}
                    // A pasted GitHub link is its owner/name, so it clones with the account that sees it.
                    onChange={(text) => (setRepo(text.replace(/^\s*(https?:\/\/)?github\.com\//, "")), setFailed(null))} />
                </View>
                {github ? (
                  <Row label="GitHub account" line="Clones with what this account can see">
                    <Choice label="GitHub account" value={by} options={logins.map((login) => ({ value: login, label: login }))} onChange={setAccount} />
                  </Row>
                ) : null}
              </Section>
              <Section title="Folder" aside={`Clones into ${dest}. Open another folder below to clone there instead.`}>
                <View style={st.rowBox}>
                  <Input bare label="Folder name" value={named ?? folder} autoCapitalize="none" autoCorrect={false} onChange={(text) => (setNamed(text), setFailed(null))} />
                </View>
              </Section>
              <DialogButton size="lg" title={busy === "clone" ? "Cloning…" : folder ? `Clone ${folder}` : "Clone"} busy={busy === "clone"} disabled={!from || busy !== null} onPress={clone} />
            </>
          ) : null}
          {read && "error" in read ? (
            <Section title="This folder">
              <Row label="Couldn't read this folder" line={read.error}>
                <DialogButton title="Retry" variant="soft" size="sm" onPress={() => setTries((n) => n + 1)} />
              </Row>
              {path !== "~" ? (
                <Pressable accessibilityRole="button" onPress={() => setPath("~")} style={({ pressed }) => pressed && st.pressed}>
                  <Row label="Go to your home folder"><Chevron /></Row>
                </Pressable>
              ) : null}
            </Section>
          ) : null}
          {here ? (
            <Section title={`In ${here.name}`} aside={ok?.truncated ? `Only the first ${ok.entries.length.toLocaleString()} are listed.` : undefined}>
              {listed.length ? listed.map((entry) => (
                <Pressable key={entry.path} accessibilityRole="button" accessibilityLabel={entry.name} onPress={() => (entry.folder ? setPath(entry.path) : onPick?.(entry.path))} style={({ pressed }) => pressed && st.pressed}>
                  <Row icon={entry.folder ? icon : undefined} label={entry.name} line={!onPick && projectAt(entry.path) ? "Added" : null} error={errorAt(entry.path)}>
                    {entry.folder ? action(entry.path) : null}
                    {entry.folder ? <Chevron /> : null}
                  </Row>
                </Pressable>
              )) : <Row label={files ? FILES_WORDS.none : "No folders in here"} line={onPick ? undefined : mode === "clone" ? "It can still go here." : "Add this one above, or go back."} />}
            </Section>
          ) : null}
        </Page>
      </View></Pushed.Provider>
    </Modal>
  );
}
