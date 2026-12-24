// A question card's files, which go with its answer: the composer's own + and tiles, on the card's field.
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { COMPOSER_WORDS } from "../../../app/shared/session/composer";
import { modelScope } from "../../../app/shared/session/model";
import type { ComposerRow } from "../../../app/shared/session/queued";
import { pickCamera, pickDocuments, pickPhotos } from "../compose/image-prep";
import { Tile } from "../compose/parts";
import { PlusButton, PlusSheet } from "../compose/Plus";
import { type Attachment, forMac, type Picked, sayProblem } from "../compose/state";
import { lists } from "../mac/mac";
import { answerFiles } from "../pair/pair";
import { space } from "../theme";
import { AttachmentSheet } from "../thread/Attachment";

/**
 * The files on a question's field (`draft`, its `tilesKey`), stored for `session`, whose answer they go with. `add`: none
 * on a held card, or a computer that takes no files in an answer from here. `waits`: why Submit does, as Send.
 */
export function useCardFiles(session: string, draft: string, held?: boolean): { tiles: ReactNode; add: ReactNode; filled: boolean; waits?: string } {
  const { files, models } = forMac();
  const { all } = useSyncExternalStore(files.owners.subscribe, () => files.of(session));
  const { tiles } = useSyncExternalStore(files.owners.subscribe, () => files.of(draft));
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === session)) as ComposerRow | undefined;
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState<Attachment | null>(null);
  const backend = row?.picked?.backend ?? row?.backend;
  const shown = tiles.flatMap((id) => all.get(id) ?? []);
  const waits = shown.some((each) => each.state === "uploading")
    ? COMPOSER_WORDS.uploading
    : shown.some((each) => each.state === "ready" && each.mime.startsWith("image/")) && !models.takesImages(backend, row?.picked?.model ?? row?.model, modelScope(session, row))
      ? COMPOSER_WORDS.noImages
      : undefined;
  useEffect(() => { if (waits === COMPOSER_WORDS.noImages) sayProblem(waits); }, [waits]);
  const add = (picked: Picked[]) => picked.forEach((each) => files.attach(session, each, backend, draft));
  const from = (pick: () => Promise<Picked[] | null>, failed: string) => () => void pick().then((got) => got && add(got), () => sayProblem(failed));
  return {
    waits,
    filled: shown.some((each) => each.state !== "failed"),
    tiles: shown.length > 0 && (
      <View style={st.tiles}>
        {shown.map((file) => <Tile key={file.id} owner={session} file={file} onOpen={() => setViewing(file)} onRemove={() => files.remove(session, file.id, draft)} />)}
        {viewing ? <AttachmentSheet owner={session} file={viewing} onClose={() => setViewing(null)} /> : null}
      </View>
    ),
    add: !held && answerFiles() && (
      <>
        <PlusButton onPress={() => setOpen(true)} />
        {open ? <PlusSheet onClose={() => setOpen(false)} onCamera={from(pickCamera, "Couldn't open the camera")} onPhotos={from(pickPhotos, "Couldn't open your photos")} onPhoto={(picked) => add([picked])} onFiles={from(pickDocuments, "Couldn't open Files")} /> : null}
      </>
    ),
  };
}

const st = StyleSheet.create({
  tiles: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", gap: space(2) },
});
