// Mobile-friendly Space management sheets matching desktop space-menu.tsx, space-look.tsx & create-space.tsx:
// Space Options (All spaces' too: New chat, New folder, Add project, Inbox or Projects view, Rename, Change icon & colour, Reorder, Delete),
// Look Editor, and Create Space.
import { useRef, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { PROJECT_ICONS } from "../../../app/shared/projects";
import { deleteSpaceWords, deleteTarget, nextProjectTint } from "../../../app/shared/sidebar";
import { ALL_SPACES, REMOVE_ALL_WORDS, type Space } from "../../../app/shared/spaces";
import {
  Check, ChevronLeft, ChevronRight, ComposeEditSquare, Folder, FolderPlus, Folders, Pencil, Sparkles, Trash, Tray, X,
} from "../../../app/ui/src/icons";
import { SpacesIcon } from "../../../app/ui/src/icons/sidebar";
import { askText } from "../ask";
import { DialogButton } from "../Button";
import { haptic } from "../haptics";
import { Card, Input, Segmented, Slider } from "../kit";
import type { ListedProject, ListedSpace } from "../mac/mac";
import { Sheet } from "../sheets/Sheet";
import { color, fontWeight, space as sp, touch } from "../theme";
import { TAG_COLORS, tintOf } from "./ground";
import { ProjectBadge } from "./rows";
import { SPACE_GLYPHS, SpaceMark } from "./SpaceMark";
import { addAllSpaces, addFolder, addSpace, deleteSpace, editSpace, orderSpaces, putProjectInSpace, removeAllSpaces, type SpaceSheetReq } from "./spaces";

/** A space's two views, as the desktop's space menu has them. */
const VIEWS = [
  ["inbox", "Inbox view", Tray],
  ["projects", "Projects view", Folders],
] as const;

const LOOK_TABS = [
  { value: "emoji", label: "Emoji" },
  { value: "icons", label: "Icons" },
] as const;

type LookTab = (typeof LOOK_TABS)[number]["value"];

function LookEditor({
  space,
  onChange,
}: {
  space: Pick<Space, "name" | "icon" | "colour" | "intensity"> & { id?: string; mac?: string };
  onChange: (patch: Partial<Pick<Space, "icon" | "colour" | "intensity" | "hue" | "depth">>) => void;
}) {
  const kind = space.icon?.startsWith("glyph:") ? "icons" : "emoji";
  const [tab, setTab] = useState<LookTab>(kind);
  const activeColour = tintOf(space);
  const intensity = space.intensity ?? 100;

  return (
    <View style={st.lookWrap}>
      <View style={st.previewRow}>
        <SpaceMark space={space} size={36} />
        <View style={{ flex: 1 }}>
          <Text style={st.previewName} numberOfLines={1}>{space.name.trim() || "New space"}</Text>
          <Text style={st.previewSub}>Icon, colour & tint</Text>
        </View>
        {space.icon ? (
          <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), onChange({ icon: null }))} style={({ pressed }) => [st.resetBtn, pressed && st.pressed]}>
            <Text style={st.resetText}>Initials</Text>
          </Pressable>
        ) : null}
      </View>

      <Segmented label="Icon type" value={tab} options={LOOK_TABS} onChange={setTab} />

      {tab === "emoji" ? (
        <View style={st.emojiGrid}>
          {PROJECT_ICONS.emoji.map((emoji) => {
            const on = space.icon === `emoji:${emoji}`;
            return (
              <Pressable key={emoji} accessibilityRole="button" accessibilityLabel={emoji} accessibilityState={{ selected: on }} onPress={() => (haptic.select(), onChange({ icon: `emoji:${emoji}` }))} style={[st.cell, on && st.cellOn]}>
                <Text style={st.emoji}>{emoji}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : (
        <View style={st.emojiGrid}>
          {Object.entries(SPACE_GLYPHS).map(([name, Glyph]) => {
            const on = space.icon === `glyph:${name}`;
            return (
              <Pressable key={name} accessibilityRole="button" accessibilityLabel={name} accessibilityState={{ selected: on }} onPress={() => (haptic.select(), onChange({ icon: `glyph:${name}` }))} style={[st.cell, on && st.cellOn]}>
                <Glyph width={18} height={18} color={on ? color.foreground : color.mutedForeground} />
              </Pressable>
            );
          })}
        </View>
      )}

      <Text style={st.heading}>COLOUR</Text>
      <View style={st.swatchRow}>
        {TAG_COLORS.map((swatch, idx) => {
          const on = idx === activeColour;
          return (
            <Pressable key={swatch} accessibilityRole="button" accessibilityLabel={PROJECT_ICONS.colours[idx] ?? `Colour ${idx + 1}`} accessibilityState={{ selected: on }} onPress={() => (haptic.select(), onChange({ colour: idx, hue: null, depth: null }))} style={[st.swatchOuter, on && st.swatchOuterOn]}>
              <View style={[st.swatch, { backgroundColor: swatch }]} />
            </Pressable>
          );
        })}
      </View>

      <Slider
        label="Tint intensity"
        unit="%"
        range={{ min: 0, max: 100, step: 5, value: intensity }}
        onChange={(v) => onChange({ intensity: v === 100 ? null : v })}
      />
    </View>
  );
}

export function SpaceSheet({
  req,
  all,
  spaces,
  projects,
  counts,
  onClose,
  onNewChat,
  onAddProject,
}: {
  req: SpaceSheetReq | null;
  /** All spaces; null once removed, when it can be brought back. */
  all: ListedSpace | null;
  spaces: readonly ListedSpace[];
  projects: readonly ListedProject[];
  counts: (space: ListedSpace) => { projects: number; chats: number };
  onClose: () => void;
  onNewChat: (space: ListedSpace) => void;
  onAddProject: (space: ListedSpace) => void;
}) {
  const [innerMode, setInnerMode] = useState<"menu" | "look" | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftIcon, setDraftIcon] = useState<string | null>(null);
  // Unpicked, a new space's colour is the first its computer's spaces don't use, as they are when it opens.
  const [draftColour, setDraftColour] = useState<number | null>(null);
  const [draftIntensity, setDraftIntensity] = useState<number | null>(null);
  // Untouched, the projects it was asked to take in; once one is tapped, what's ticked.
  const [pickedProjects, setPickedProjects] = useState<string[] | null>(null);
  const [shutting, setShutting] = useState(false);
  const afterClose = useRef<(() => void) | null>(null);

  if (!req) return null;

  const close = () => {
    const go = afterClose.current;
    afterClose.current = null;
    setShutting(false);
    setInnerMode(null);
    setDraftName("");
    setDraftIcon(null);
    setDraftColour(null);
    setDraftIntensity(null);
    setPickedProjects(null);
    onClose();
    go?.();
  };
  // Slide this sheet down before opening a prompt or another sheet, so iOS never drops it during dismissal.
  const shutThen = (go?: () => void) => {
    afterClose.current = go ?? null;
    setShutting(true);
  };

  // --- CREATE SPACE ---
  if (req.mode === "create") {
    const macProjects = projects.filter((p) => p.mac === req.mac).sort((a, b) => a.name.localeCompare(b.name));
    const chosen = pickedProjects ?? req.initialProjects ?? [];
    const initSet = new Set(chosen);
    const toggleProj = (id: string) => {
      haptic.select();
      setPickedProjects(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
    };
    const colour = draftColour ?? nextProjectTint(spaces.filter((s) => s.mac === req.mac));
    const draft: Pick<Space, "name" | "icon" | "colour" | "intensity"> = {
      name: draftName || "New space",
      icon: draftIcon,
      colour,
      intensity: draftIntensity,
    };
    const create = () => {
      const name = draftName.trim();
      if (!name) return;
      const ids = [...initSet];
      shutThen(() => void addSpace(req.mac, { name, icon: draftIcon, colour, intensity: draftIntensity }, ids));
    };
    return (
      <Sheet title="New space" shut={shutting} onClose={close} pin footer={
        <DialogButton title="Create space" size="lg" disabled={!draftName.trim()} onPress={create} />
      }>
        {all ? null : (
          <Card>
            <Pressable accessibilityRole="button" onPress={() => shutThen(addAllSpaces)} style={({ pressed }) => [st.row, pressed && st.pressed]}>
              <SpacesIcon width={18} height={18} color={color.foreground} />
              <Text style={st.rowText}>Add All spaces</Text>
            </Pressable>
          </Card>
        )}
        <Input label="Space name" value={draftName} onChange={setDraftName} autoFocus returnKeyType="done" onSubmitEditing={create} />
        <LookEditor
          space={draft}
          onChange={(patch) => {
            if ("icon" in patch) setDraftIcon(patch.icon ?? null);
            if ("colour" in patch && typeof patch.colour === "number") setDraftColour(patch.colour);
            if ("intensity" in patch) setDraftIntensity(patch.intensity ?? null);
          }}
        />
        {macProjects.length > 0 ? (
          <>
            <Text style={st.heading}>PROJECTS TO MOVE IN</Text>
            <Card>
              {macProjects.map((p) => {
                const on = initSet.has(p.id);
                return (
                  <Pressable key={p.id} accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={() => toggleProj(p.id)} style={({ pressed }) => [st.row, pressed && st.pressed]}>
                    <ProjectBadge project={p} />
                    <Text style={st.rowText} numberOfLines={1}>{p.name}</Text>
                    {on ? <Check width={16} height={16} color={color.link} /> : null}
                  </Pressable>
                );
              })}
            </Card>
          </>
        ) : null}
      </Sheet>
    );
  }

  const isAll = req.space.id === ALL_SPACES;
  const live = (isAll ? all : undefined) ?? spaces.find((s) => s.mac === req.space.mac && s.id === req.space.id) ?? req.space;
  const sameMacSpaces = spaces.filter((s) => s.mac === live.mac);
  const idx = sameMacSpaces.findIndex((s) => s.id === live.id);
  const only = isAll || sameMacSpaces.length <= 1;
  const view = innerMode ?? req.mode;

  const moveSpace = (dir: -1 | 1) => {
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= sameMacSpaces.length) return;
    const ids = sameMacSpaces.map((s) => s.id);
    const [item] = ids.splice(idx, 1);
    ids.splice(target, 0, item!);
    void orderSpaces(live.mac, ids);
  };

  const confirmDelete = () => {
    const to = deleteTarget(sameMacSpaces, live.id);
    if (!to) return;
    const { projects: pc, chats: cc } = counts(live);
    const words = deleteSpaceWords(live.name, pc, cc, to.name);
    Alert.alert(words.title, words.description, [
      { text: "Cancel", style: "cancel" },
      { text: words.confirm, style: "destructive", onPress: () => shutThen(() => void deleteSpace(live.mac, live.id, to.id)) },
    ]);
  };

  const confirmRemoveAll = () =>
    Alert.alert(REMOVE_ALL_WORDS.title, REMOVE_ALL_WORDS.description, [
      { text: "Cancel", style: "cancel" },
      { text: REMOVE_ALL_WORDS.confirm, onPress: () => shutThen(removeAllSpaces) },
    ]);

  return (
    <Sheet title={view === "look" ? "Icon & colour" : live.name} shut={shutting} onClose={close}>
      {view === "look" ? (
        <LookEditor space={live} onChange={(patch) => void editSpace(live.mac, live.id, patch)} />
      ) : (
        <>
          <Card>
            <Pressable accessibilityRole="button" onPress={() => shutThen(() => onNewChat(live))} style={({ pressed }) => [st.row, pressed && st.pressed]}>
              <ComposeEditSquare width={18} height={18} color={color.foreground} />
              <Text style={st.rowText}>New chat</Text>
            </Pressable>
            {isAll ? null : <Pressable accessibilityRole="button" onPress={() => shutThen(() => void askText("New folder", "", { confirm: "Create" }).then((name) => name?.trim() && void addFolder(live.mac, name, { space: live.id, project: null, parent: null, place: Date.now() })))} style={({ pressed }) => [st.row, pressed && st.pressed]}>
              <Folder width={18} height={18} color={color.foreground} />
              <Text style={st.rowText}>New folder</Text>
            </Pressable>}
            <Pressable accessibilityRole="button" onPress={() => shutThen(() => onAddProject(live))} style={({ pressed }) => [st.row, pressed && st.pressed]}>
              <FolderPlus width={18} height={18} color={color.foreground} />
              <Text style={st.rowText}>Add a project…</Text>
            </Pressable>
          </Card>

          <Card>
            {VIEWS.map(([id, label, Icon]) => {
              const on = (live.view ?? "inbox") === id;
              return (
                <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => shutThen(() => { if (!on) void editSpace(live.mac, live.id, { view: id }); })} style={({ pressed }) => [st.row, pressed && st.pressed]}>
                  <Icon width={18} height={18} color={color.foreground} />
                  <Text style={st.rowText}>{label}</Text>
                  {on ? <Check width={16} height={16} color={color.link} /> : null}
                </Pressable>
              );
            })}
          </Card>

          <Card>
            <Pressable accessibilityRole="button" onPress={() => shutThen(() => void askText("Space name", live.name, { confirm: "Save" }).then((name) => name?.trim() && name.trim() !== live.name && void editSpace(live.mac, live.id, { name: name.trim() })))} style={({ pressed }) => [st.row, pressed && st.pressed]}>
              <Pencil width={18} height={18} color={color.foreground} />
              <Text style={st.rowText}>Space name</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), setInnerMode("look"))} style={({ pressed }) => [st.row, pressed && st.pressed]}>
              <Sparkles width={18} height={18} color={color.foreground} />
              <Text style={st.rowText}>Change icon & colour</Text>
              <SpaceMark space={live} size={20} />
            </Pressable>
            {!only && idx > 0 ? (
              <Pressable accessibilityRole="button" onPress={() => moveSpace(-1)} style={({ pressed }) => [st.row, pressed && st.pressed]}>
                <ChevronLeft width={18} height={18} color={color.foreground} />
                <Text style={st.rowText}>Move space left</Text>
              </Pressable>
            ) : null}
            {!only && idx >= 0 && idx < sameMacSpaces.length - 1 ? (
              <Pressable accessibilityRole="button" onPress={() => moveSpace(1)} style={({ pressed }) => [st.row, pressed && st.pressed]}>
                <ChevronRight width={18} height={18} color={color.foreground} />
                <Text style={st.rowText}>Move space right</Text>
              </Pressable>
            ) : null}
          </Card>

          {isAll ? (
            <Card>
              <Pressable accessibilityRole="button" onPress={confirmRemoveAll} style={({ pressed }) => [st.row, pressed && st.pressed]}>
                <X width={18} height={18} color={color.foreground} />
                <Text style={st.rowText}>Remove All spaces…</Text>
              </Pressable>
            </Card>
          ) : null}
          {!only ? (
            <Card>
              <Pressable accessibilityRole="button" onPress={confirmDelete} style={({ pressed }) => [st.row, pressed && st.pressed]}>
                <Trash width={18} height={18} color={color.destructive} />
                <Text style={[st.rowText, { color: color.destructive }]}>Delete space…</Text>
              </Pressable>
            </Card>
          ) : null}
        </>
      )}
    </Sheet>
  );
}

/** Convenience helper for moving a project to another space after adding a folder on mobile. */
export async function assignProjectSpace(mac: string, projectId: string, spaceId: string) {
  await putProjectInSpace(mac, projectId, spaceId);
}

const st = StyleSheet.create({
  lookWrap: { gap: sp(3) },
  previewRow: { flexDirection: "row", alignItems: "center", gap: sp(3), paddingHorizontal: 4 },
  previewName: { fontSize: 16, fontWeight: fontWeight.semibold, color: color.foreground },
  previewSub: { fontSize: 12, color: color.mutedForeground },
  resetBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, backgroundColor: color.fill },
  resetText: { fontSize: 12, fontWeight: fontWeight.medium, color: color.mutedForeground },
  emojiGrid: { flexDirection: "row", flexWrap: "wrap", gap: 4, justifyContent: "space-between" },
  cell: { width: 42, height: 42, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  cellOn: { backgroundColor: color.selection },
  emoji: { fontSize: 22 },
  heading: { fontSize: 12, fontWeight: fontWeight.semibold, letterSpacing: 0.5, color: color.faintForeground, paddingHorizontal: 4 },
  swatchRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "space-between", paddingHorizontal: 2 },
  swatchOuter: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: "transparent" },
  swatchOuterOn: { borderColor: color.foreground },
  swatch: { width: 22, height: 22, borderRadius: 11 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: touch, paddingHorizontal: 16 },
  rowText: { flex: 1, fontSize: 16, color: color.foreground },
  pressed: { backgroundColor: color.fillHover },
});
