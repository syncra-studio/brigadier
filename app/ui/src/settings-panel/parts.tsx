import { createContext, type KeyboardEvent, type ReactNode, use, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Input } from "../components/input";
import { ProfileDisc } from "../browser/profile-mark";
import { useOnline } from "../daemon";
import { Undo } from "../icons/thread";
import { Avatar } from "../landing/pr-parts";
import { daemonSource, type FolderCheck } from "../projects/store";
import { attempt, failures, forgive } from "./store";

/** What the settings panel's pages are made of: their cards, rows and names, and what a save that failed says. */

export const CARD = "flex shrink-0 flex-col divide-y divide-divider overflow-hidden rounded-surface bg-fill-subtle";
export const LINE = "flex min-h-10 w-full items-center gap-2 px-3 text-start text-label";
export const PRESS = "cursor-pointer hover:bg-fill focus-visible:focus-ring";
export const BLOCK = "flex flex-col gap-1.5 px-3 py-2.5";

/** Whose page it is: its saves and what they say are kept under its id. */
export const Owner = createContext({ id: "", name: "" });
/** Saves one setting of the page's; a refusal shows under it. */
export function useSave(): (field: string, send: () => Promise<unknown>) => void {
  const { id, name } = use(Owner);
  return (field, send) => void attempt(id, name, field, send);
}
const useFailure = (field: string) => failures.use()[`${use(Owner).id}.${field}`];

export const Title = ({ children }: { children: string }) => (
  <div className="flex h-7 shrink-0 items-end px-1 pb-1">
    <h3 className="text-xs font-medium text-muted-foreground">{children}</h3>
  </div>
);

/** What a save that failed says, under what it was for. */
export function Failed({ field, className = "px-3 pb-2.5" }: { field: string; className?: string }) {
  const failed = useFailure(field);
  if (!failed) return null;
  return (
    <p role="alert" className={cx("flex items-start gap-2 text-xs text-destructive", className)}>
      <span className="min-w-0 wrap-break-word">Not saved: {failed.why}</span>
      <Button variant="link-blue" size="inline" className="shrink-0" onClick={failed.again}>
        Try again
      </Button>
    </p>
  );
}

/** One setting: its name, a quiet note of where it comes from, a way back to that, then its control. */
export function Row({ label, title, field, note, reset, onReset, children }: { label: string; /** What it does, on hover. */ title?: string; field: string; note?: string | false; reset?: string | false; onReset?: () => void; children: ReactNode }) {
  return (
    <div data-field={field}>
      <div className={LINE}>
        <span className="flex min-w-0 flex-1 flex-col py-1.5">
          <span title={title} className="truncate">
            {label}
          </span>
          {note && (
            <span title={note} className="truncate text-2xs text-faint-foreground">
              {note}
            </span>
          )}
        </span>
        {reset && (
          <TooltipIconButton tooltip={reset} size="icon-xs" onClick={onReset}>
            <Undo />
          </TooltipIconButton>
        )}
        {children}
      </div>
      <Failed field={field} />
    </div>
  );
}

/** A name and what's wrong with it: empty, the last one stays. */
export function NameField({ text, label, onText, ...props }: { text: string; label: string; onText: (text: string) => void; onBlur: () => void; onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void }) {
  const empty = !text.trim();
  return (
    <div data-field="name" className="flex min-w-0 flex-1 flex-col gap-1">
      <Input {...props} aria-label={label} value={text} maxLength={80} spellCheck={false} aria-invalid={empty} onChange={(event) => onText(event.currentTarget.value)} />
      {empty && (
        <p role="alert" className="px-3.5 text-xs text-destructive">
          Name can't be empty.
        </p>
      )}
      <Failed field="name" className="px-3.5" />
    </div>
  );
}

/** A setting's text as it's typed, saved when it's left, by Enter in a line, or as its page goes; Escape puts the saved one back. One refused stays typed. */
export function useTyped(field: string, value: string, onSave: (text: string) => void) {
  const { id } = use(Owner);
  const failed = useFailure(field);
  const [text, setText] = useState(value);
  const sent = useRef(value);
  useEffect(() => setText(value), [value]);
  useEffect(() => void (failed && setText(sent.current)), [failed]);
  const now = useRef({ text, value, onSave });
  now.current = { text, value, onSave };
  const save = () => {
    const { text, value, onSave } = now.current;
    if (text === value) return;
    sent.current = text;
    onSave(text);
  };
  useEffect(() => save, []);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.target.blur();
    if (event.key !== "Escape" || text === value) return;
    event.stopPropagation();
    setText(value);
    forgive(id, field);
  };
  return { text, setText, field: { onBlur: save, onKeyDown } };
}

export const Login = ({ login }: { login: string }) => (
  <span className="flex min-w-0 items-center gap-2">
    <Avatar login={login} size="size-4" />
    <span className="truncate">@{login}</span>
  </span>
);

export const Profile = ({ name, hue }: { name: string; hue: number }) => (
  <span className="flex min-w-0 items-center gap-2">
    <ProfileDisc profile={{ name, hue }} size="sm" />
    <span className="truncate">{name}</span>
  </span>
);

/** What each project's folder is now, by its path, as Rust looks while the page shows. */
export function useFolders(folders: string[]): Record<string, FolderCheck> {
  const online = useOnline();
  const [checks, setChecks] = useState<Record<string, FolderCheck>>({});
  useEffect(() => {
    if (!online) return;
    let live = true;
    // One unread says nothing of its folder.
    const look = () => folders.forEach((folder) => daemonSource.check(folder).then((check) => live && setChecks((now) => ({ ...now, [folder]: check })), () => {}));
    look();
    // One put back in Finder is found as the window comes back.
    addEventListener("focus", look);
    return () => {
      live = false;
      removeEventListener("focus", look);
    };
  }, [online, folders.join("\n")]);
  return checks;
}

/** An account's login where it's kept as `github:<host>:<login>` on `host`; any other as it is. */
export function loginOn(account: string, host = "github.com"): string {
  const [, at, login] = /^github:(.+):([^:]+)$/.exec(account) ?? [];
  return login && at!.toLowerCase() === host.toLowerCase() ? login : account;
}
