import { useState } from "react";

import { Button } from "../components/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { FolderOpen, Plus, Spinner, X } from "../icons";
import { errorText } from "../onboarding/api";
import { type Draft, draftOf } from "./plugins-dialogs";
import { Mark } from "./plugins-row";
import { isAddress, KIND, keyName, type Own, ownFolder, ownThing, readOwn } from "./plugins-things";

type Key = { id: number; name: string; value: string };

/** What Rust adds for what was pasted; `keys` a server's, sent to an address as headers and set for a command. */
export function ownDraft(own: Own, keys: Key[] = []): Draft {
  if (own.repo) return draftOf({ kind: "skill", from: own.repo });
  if (own.kind === "skill") return draftOf({ kind: "skill", folder: own.text });
  const remote = isAddress(own.text);
  return draftOf({ kind: "server", remote, name: own.name, url: own.text, command: own.text, values: keys });
}

const KEPT = window.brigadier?.platform === "darwin" ? "Its value, kept in your Keychain" : "Its value, kept in secure storage";

/** Add your own: one field that takes a link, an address, a command or a folder, and says back what it found. */
export function AddOwn({ onAdd, pickFolder, onClose }: { onAdd: (own: Own, draft: Draft) => Promise<void>; pickFolder: () => Promise<string | null>; onClose: () => void }) {
  const [text, setText] = useState("");
  const [folder, setFolder] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [keys, setKeys] = useState<Key[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const own = folder ? ownFolder(folder) : readOwn(text, true);
  const server = own?.kind === "server";
  const thing = own && ownThing(own, []);
  const edit = (id: number, change: Partial<Key>) => setKeys((now) => now.map((each) => (each.id === id ? { ...each, ...change } : each)));
  const type = (next: string, picked: string | null = null) => (setText(next), setFolder(picked), setError(null));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-dialog="add" showCloseButton={false} frame="project-dialog max-w-project-dialog gap-5 overflow-y-auto p-6">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3">
            <DialogTitle className="min-w-0 flex-1">Add your own</DialogTitle>
            <DialogClose render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Close" />}>
              <X />
            </DialogClose>
          </div>
          <DialogDescription>Paste what you were given. Brigadier works out what it is.</DialogDescription>
        </div>
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!own || busy) return;
            const named = { ...own, name: keyName(name ?? own.name) };
            setBusy(true);
            setError(null);
            onAdd(named, ownDraft(named, keys)).catch((cause: unknown) => (setBusy(false), setError(errorText(cause))));
          }}
        >
          <div className="flex items-center gap-2">
            <Input autoFocus aria-label="A link, a server's address or a command" placeholder="A link, a server's address or a command" value={text} onChange={(event) => type(event.target.value)} />
            <Button variant="outline" onClick={() => void pickFolder().then((picked) => picked && type(picked, picked), (cause: unknown) => setError(errorText(cause)))}>
              <FolderOpen aria-hidden />
              Folder…
            </Button>
          </div>
          <div aria-live="polite" className="flex min-h-15 flex-col justify-center gap-3 rounded-settings border border-divider bg-fill-subtle px-3 py-2.75">
            {thing ? (
              <div className="flex items-center gap-3">
                <Mark thing={thing} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{server ? (name ?? thing.name) : thing.name}</span>
                    <span className="shrink-0 text-xs text-faint-foreground">{KIND[thing.kind]}</span>
                  </span>
                  <span className="text-xs text-quiet-foreground">
                    {thing.line}. {thing.about}
                  </span>
                </span>
              </div>
            ) : (
              <p className="px-1 text-xs text-quiet-foreground">{text.trim() ? "That isn't a link, an address or a command yet." : "It shows here before you add it."}</p>
            )}
            {server && (
              <>
                <Input aria-label="Its name" title="What your agents call it" value={name ?? own.name} onChange={(event) => setName(event.target.value)} />
                {keys.map((key) => (
                  <div key={key.id} className="flex items-center gap-2">
                    <Input aria-label="Key's name" placeholder={isAddress(own.text) ? "Authorization" : "API_KEY"} value={key.name} onChange={(event) => edit(key.id, { name: event.target.value })} />
                    <Input aria-label="Key's value" type="password" placeholder={KEPT} value={key.value} onChange={(event) => edit(key.id, { value: event.target.value })} />
                    <Button variant="ghost" size="icon-sm" aria-label="Remove this key" onClick={() => setKeys((now) => now.filter((each) => each.id !== key.id))}>
                      <X aria-hidden />
                    </Button>
                  </div>
                ))}
                <Button variant="ghost" size="xs" className="-ms-1 self-start text-quiet-foreground" onClick={() => setKeys((now) => [...now, { id: Date.now(), name: "", value: "" }])}>
                  <Plus aria-hidden />
                  It needs a key
                </Button>
              </>
            )}
          </div>
          <ErrorLine error={error} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!own || busy}>
              {busy && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
              Add
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
