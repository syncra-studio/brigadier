// Native iOS Liquid Glass Add project / folder browser sheet: matches desktop's projects/add-project.tsx
// (add a folder as-is, or clone a repository into it) with iOS inset-grouped cards, clean pressed states,
// and zero header/content collision.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Frame } from "../../../app/shared/client";
import { baseName, dirName, FILES_WORDS } from "../../../app/shared/files";
import { cloneUrl, folderFromUrl, folderProblem, SHORTHAND } from "../../../app/shared/projects";
import { newProjectId, type Project } from "../../../app/shared/rows";
import { ChevronRight, Folder } from "../../../app/ui/src/icons";
import { signed } from "../act/act";
import { DialogButton } from "../Button";
import { haptic } from "../haptics";
import { Input, Segmented } from "../kit";
import { ask } from "../link";
import { Skeleton, Spinning } from "../Loader";
import { lists } from "../mac/mac";
import { refusal } from "../powers/powers";
import { Choice, Row, st as settingsSt } from "../settings/parts";
import { Card, group } from "../sheets/group";
import { Sheet } from "../sheets/Sheet";
import { color, fontWeight, space } from "../theme";
import { ErrorLine } from "../thread/rows/parts";
import { ProjectBadge } from "./rows";

type Entry = { name: string; folder: boolean; path: string };
type Browsed = { path: string; up: string | null; entries: Entry[]; truncated: boolean };
type Made = { id: string; name: string; folder: string };

const PAGE_STEP = 120;

/** Where most of your projects are, where the desktop's clones go by default [D627]; else home. */
const usual = (projects: readonly Project[]) => {
  const count = new Map<string, number>();
  for (const { folder } of projects) count.set(dirName(folder), (count.get(dirName(folder)) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] || "~";
};

/** Shorten `/Users/<name>/...` to `~/...` so paths stay crisp on one line on iPhone. */
const shortPath = (p: string) => p.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");

export function Folders({
  onClose,
  onPick,
  onStart,
  onAdded,
  files = false,
  title = "Add project",
  initial,
}: {
  onClose: () => void;
  onPick?: (path: string) => void;
  onStart?: (project: Project) => void;
  onAdded?: (projectId: string) => void;
  files?: boolean;
  title?: string;
  initial?: string;
}) {
  const { projects } = useSyncExternalStore(lists.subscribe, lists.get);
  const [path, setPath] = useState(() => initial ?? (onPick ? "~" : usual(projects)));
  const [tries, setTries] = useState(0);
  const [read, setRead] = useState<Browsed | { error: string } | null>(null);
  const [reading, setReading] = useState(true);
  const [mode, setMode] = useState<"folder" | "clone">("folder");
  const [repo, setRepo] = useState("");
  const [named, setNamed] = useState<string | null>(null);
  const [account, setAccount] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ at: string; error: string } | null>(null);
  const [done, setDone] = useState<Made | null>(null);
  const [limit, setLimit] = useState(PAGE_STEP);
  const liveRef = useRef(true);
  useEffect(() => () => { liveRef.current = false; }, []);

  useEffect(() => {
    let live = true;
    setReading(true);
    setLimit(PAGE_STEP);
    const got = (now: Browsed | { error: string }) => live && (setRead(now), setReading(false));
    void ask({ op: "browse", path }).then(
      (reply) => got(reply.ok ? (reply as Browsed) : { error: refusal(reply) }),
      () => got({ error: "The connection was lost." }),
    );
    return () => void (live = false);
  }, [path, tries]);

  const ok = read && !("error" in read) ? read : null;
  const here = ok ? { name: baseName(ok.path) || ok.path, path: ok.path } : null;
  const listed = useMemo(() => (ok ? ok.entries.filter((entry) => entry.folder || files) : []), [ok, files]);
  const visibleEntries = useMemo(() => listed.slice(0, limit), [listed, limit]);
  const projectAt = (at: string) => projects.find((each) => each.folder === at && !each.removing);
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
    if (reply.ok) {
      const projId = reply.project?.id ?? made.id;
      onAdded?.(projId);
      setDone({ ...made, id: projId, name: reply.project?.name ?? made.name });
    } else {
      setFailed({ at, error: refusal(reply) });
    }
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
    const how = github ? [from.replace(/\.git$/, ""), "--github", ...(by ? ["--account", by] : [])] : [cloneUrl(from)];
    void signed(["projects", "clone", how[0]!, "--to", dest, ...how.slice(1), "--id", id]).then(took("clone", { id, name: folder, folder: dest }));
  };

  const errorAt = (at: string) => (failed?.at === at ? failed.error : null);
  const current = here && projectAt(here.path);

  if (done) {
    const made = projects.find((each) => each.id === done.id);
    return (
      <Sheet title={title} start="medium" onClose={onClose}>
        <Card>
          <View style={s.folderRow}>
            <View style={s.iconSlot}>{made ? <ProjectBadge project={made} /> : <Folder width={19} height={19} color={color.mutedForeground} />}</View>
            <View style={s.words}>
              <Text style={s.rowTitle} numberOfLines={1}>{`Added ${done.name}`}</Text>
              <Text style={s.rowSub} numberOfLines={1} ellipsizeMode="middle">{shortPath(done.folder)}</Text>
            </View>
          </View>
        </Card>
        <Text style={s.aside}>It’s in your sidebar now, on your computer and here.</Text>
        <View style={s.doneBtns}>
          {made && onStart ? <DialogButton size="lg" title={`Start a chat in ${made.name}`} onPress={() => onStart(made)} /> : null}
          <DialogButton size="lg" variant="secondary" title="Add another" onPress={() => (setDone(null), setRepo(""), setNamed(null))} />
          <DialogButton size="lg" variant="ghost" title="Done" onPress={onClose} />
        </View>
      </Sheet>
    );
  }

  return (
    <Sheet
      title={title}
      start="large"
      onBack={ok?.up ? () => (haptic.soft(), setPath(ok.up!)) : undefined}
      onClose={onClose}
    >
      {onPick ? null : (
        <Segmented
          label="Add project from"
          value={mode}
          options={[{ value: "folder", label: "A folder" }, { value: "clone", label: "Clone a repository" }]}
          onChange={(next) => (setMode(next), setFailed(null))}
        />
      )}

      {reading ? (read ? <Spinning words="Reading folder…" /> : <Skeleton words="Reading folder…" />) : null}

      {here && mode === "folder" ? (
        <View style={s.section}>
          <Text style={group.heading}>This folder</Text>
          <Card>
            <View style={s.folderRow}>
              <View style={s.iconSlot}><Folder width={19} height={19} color={color.mutedForeground} /></View>
              <View style={s.words}>
                <Text style={s.rowTitle} numberOfLines={1}>{here.name}</Text>
                <Text style={s.rowSub} numberOfLines={1} ellipsizeMode="middle">{current ? "Already a project" : shortPath(here.path)}</Text>
                <ErrorLine error={errorAt(here.path)} xs />
              </View>
              {onPick ? (
                <DialogButton title="Choose" size="sm" onPress={() => onPick(here.path)} />
              ) : current ? (
                onStart ? <DialogButton title="New chat" variant="soft" size="sm" onPress={() => onStart(current)} /> : null
              ) : (
                <DialogButton title="Add" size="sm" busy={busy === here.path} disabled={busy !== null} onPress={() => add(here.path)} />
              )}
            </View>
          </Card>
          {!onPick && !current ? <Text style={s.aside}>Add this folder as-is, or open one below.</Text> : null}
        </View>
      ) : null}

      {here && mode === "clone" ? (
        <View style={s.cloneStack}>
          <View style={s.section}>
            <Text style={group.heading}>Repository</Text>
            <Card>
              <View style={settingsSt.rowBox}>
                <Input
                  bare
                  label="URL or owner/name"
                  value={repo}
                  error={errorAt("clone")}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  returnKeyType="go"
                  onSubmitEditing={clone}
                  onChange={(text) => (setRepo(text.replace(/^\s*(https?:\/\/)?github\.com\//, "")), setFailed(null))}
                />
              </View>
              {github ? (
                <Row label="GitHub account" line="Clones with what this account can see">
                  <Choice label="GitHub account" value={by} options={logins.map((login) => ({ value: login, label: login }))} onChange={setAccount} />
                </Row>
              ) : null}
            </Card>
            <Text style={s.aside}>A git URL, or owner/name on GitHub.</Text>
          </View>

          <View style={s.section}>
            <Text style={group.heading}>Folder name</Text>
            <Card>
              <View style={settingsSt.rowBox}>
                <Input
                  bare
                  label="Folder name"
                  value={named ?? folder}
                  autoCapitalize="none"
                  autoCorrect={false}
                  onChange={(text) => (setNamed(text), setFailed(null))}
                />
              </View>
            </Card>
            <Text style={s.aside} numberOfLines={2}>{`Clones into ${shortPath(dest)}.`}</Text>
          </View>

          <DialogButton
            size="lg"
            title={busy === "clone" ? "Cloning…" : folder ? `Clone ${folder}` : "Clone"}
            busy={busy === "clone"}
            disabled={!from || busy !== null}
            onPress={clone}
          />
        </View>
      ) : null}

      {read && "error" in read ? (
        <View style={s.section}>
          <Text style={group.heading}>This folder</Text>
          <Card>
            <View style={s.folderRow}>
              <View style={s.words}>
                <Text style={s.rowTitle}>Couldn’t read this folder</Text>
                <Text style={s.rowSub}>{read.error}</Text>
              </View>
              <DialogButton title="Retry" variant="soft" size="sm" onPress={() => setTries((n) => n + 1)} />
            </View>
            {path !== "~" ? (
              <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), setPath("~"))} style={({ pressed }) => [s.folderRow, pressed && s.rowPressed]}>
                <Text style={[s.rowTitle, { flex: 1 }]}>Go to your home folder</Text>
                <ChevronRight width={14} height={14} color={color.faintForeground} />
              </Pressable>
            ) : null}
          </Card>
        </View>
      ) : null}

      {here ? (
        <View style={s.section}>
          <Text style={group.heading}>{`In ${here.name}`}</Text>
          {listed.length === 0 ? (
            <Card>
              <View style={s.folderRow}>
                <View style={s.words}>
                  <Text style={s.rowTitle}>{files ? FILES_WORDS.none : "No folders in here"}</Text>
                  {!onPick ? <Text style={s.rowSub}>{mode === "clone" ? "You can still clone here." : "Add this folder above, or go back."}</Text> : null}
                </View>
              </View>
            </Card>
          ) : (
            <Card>
              {visibleEntries.map((entry) => {
                const added = !onPick && Boolean(projectAt(entry.path));
                const err = errorAt(entry.path);
                return (
                  <Pressable
                    key={entry.path}
                    accessibilityRole="button"
                    accessibilityLabel={entry.name}
                    onPress={() => (haptic.soft(), entry.folder ? setPath(entry.path) : onPick?.(entry.path))}
                    style={({ pressed }) => [s.folderRow, pressed && s.rowPressed]}
                  >
                    {entry.folder ? <View style={s.iconSlot}><Folder width={18} height={18} color={color.mutedForeground} /></View> : null}
                    <View style={s.words}>
                      <Text style={s.rowTitle} numberOfLines={1}>{entry.name}</Text>
                      {added ? <Text style={s.rowSub}>Added</Text> : null}
                      {err ? <ErrorLine error={err} xs /> : null}
                    </View>
                    {entry.folder ? (
                      onPick ? (
                        <DialogButton title="Choose" variant="soft" size="sm" onPress={() => onPick(entry.path)} />
                      ) : !added && mode === "folder" ? (
                        <DialogButton title="Add" variant="soft" size="sm" busy={busy === entry.path} disabled={busy !== null} onPress={() => add(entry.path)} />
                      ) : null
                    ) : null}
                    {entry.folder ? <ChevronRight width={13} height={13} color={color.faintForeground} /> : null}
                  </Pressable>
                );
              })}
              {listed.length > limit ? (
                <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), setLimit((n) => n + PAGE_STEP))} style={({ pressed }) => [s.moreRow, pressed && s.rowPressed]}>
                  <Text style={s.moreText}>{`Show ${Math.min(PAGE_STEP, listed.length - limit)} more`}</Text>
                </Pressable>
              ) : null}
            </Card>
          )}
          {ok?.truncated ? <Text style={s.aside}>{`Only the first ${ok.entries.length.toLocaleString()} items are listed.`}</Text> : null}
        </View>
      ) : null}
    </Sheet>
  );
}

const s = StyleSheet.create({
  section: { gap: 14 },
  cloneStack: { gap: space(4) },
  folderRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 10 },
  rowPressed: { backgroundColor: color.fill },
  iconSlot: { width: 24, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { fontSize: 16, fontWeight: fontWeight.normal, color: color.foreground },
  rowSub: { fontSize: 13, color: color.mutedForeground },
  aside: { fontSize: 13, color: color.mutedForeground, paddingHorizontal: 6, marginTop: -6 },
  doneBtns: { gap: space(2.5), marginTop: space(1) },
  moreRow: { minHeight: 46, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  moreText: { fontSize: 14, fontWeight: fontWeight.medium, color: color.link },
});
