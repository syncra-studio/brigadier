// The real Settings › Storage view, fed the mockup's fake counts: the screen the app draws, outside Electron.
// Settings first, as the app loads it: storage.tsx reaches pages.ts back through shell.tsx.
import "../../src/settings/pages";
import { StorageView } from "../../src/settings/storage";
import type { SessionRow } from "../../src/sidebar/words";
import { chats, show, storage } from "./fake";

show(<StorageView storage={storage} rows={chats as unknown as SessionRow[]} />);
