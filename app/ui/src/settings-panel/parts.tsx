import { type ComponentProps, createContext, type KeyboardEvent, type ReactNode, use, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { ProfileDisc } from "../browser/profile-mark";
import { useOnline } from "../daemon";
import { SettingsCog } from "../icons";
import { Undo } from "../icons/thread";
import { Avatar } from "../landing/pr-parts";
import { daemonSource, type FolderCheck } from "../projects/store";
import { attempt, failures, forgive } from "./store";

/** What the settings pages are made of: their columns, sheets, rows and names, and what a save that failed says. */

export const CARD = "settings-sheet flex shrink-0 flex-col divide-y divide-divider";
export const LINE = "flex min-h-11 w-full items-center gap-2 ps-3.5 pe-2 text-start text-label";

/** A settings page under its breadcrumb, which stays as the rest scrolls: its own part, and beside it, or under it where there's no room, what's picked for it. */
export const Columns = ({ crumbs, aside, label, children }: { crumbs: ReactNode; aside: ReactNode; label: string; children: ReactNode }) => (
  <>
    <div className="settings-top shrink-0 px-6">{crumbs}</div>
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="settings-columns flex min-h-full flex-col">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col px-6 pb-5">{children}</div>
        <aside aria-label={label} className="studio flex shrink-0 flex-col px-6 pb-5">
          {aside}
        </aside>
      </div>
    </div>
  </>
);

/**
 * Where you are: the page's icon and name, then a step at a time, one before the last a press away, the name too with
 * `onTitle`. `end`: what the page does, at the row's end, each on its own so a line there can give way before the steps.
 */
export function Crumbs({ title = "Space settings", icon = <SettingsCog className="text-muted-foreground" />, onTitle, steps, end }: { title?: string; icon?: ReactNode; onTitle?: () => void; steps: { name: string; onOpen?: () => void }[]; end?: ReactNode }) {
  const name = (
    <>
      <span aria-hidden className="flex size-icon-md shrink-0 *:size-full">
        {icon}
      </span>
      {title}
    </>
  );
  return (
    <div className={cx("settings-lead app-drag flex h-14 shrink-0 items-center gap-2 text-sm", Boolean(end) && "win:pe-caption")}>
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5">
        {onTitle ? (
          <button type="button" onClick={onTitle} className="app-no-drag flex shrink-0 cursor-pointer items-center gap-1.5 rounded-sm font-medium hover:underline focus-visible:focus-ring">
            {name}
          </button>
        ) : (
          <span className="flex shrink-0 items-center gap-1.5 font-medium">{name}</span>
        )}
        {steps.map(({ name, onOpen }, i) => (
          <span key={i} className="flex min-w-0 items-center gap-1.5">
            <span aria-hidden className="text-faint-foreground">
              /
            </span>
            {onOpen ? (
              <button type="button" onClick={onOpen} className="app-no-drag min-w-0 cursor-pointer truncate rounded-sm font-medium hover:underline focus-visible:focus-ring">
                {name}
              </button>
            ) : (
              <span aria-current="page" className="min-w-0 truncate text-muted-foreground">
                {name}
              </span>
            )}
          </span>
        ))}
      </nav>
      {end}
    </div>
  );
}

/** What deletes or removes, at a page's foot. */
export const Remove = (props: Pick<ComponentProps<typeof Button>, "disabled" | "title" | "onClick" | "children">) => (
  <Button variant="link" size="sm" className="-ms-2 self-start text-label font-normal! text-destructive! no-underline! hover:bg-destructive-wash" {...props} />
);

/** Whose page it is: its saves and what they say are kept under its id. */
export const Owner = createContext({ id: "", name: "" });
/** Saves one setting of the page's; a refusal shows under it. */
export function useSave(): (field: string, send: () => Promise<unknown>) => void {
  const { id, name } = use(Owner);
  return (field, send) => void attempt(id, name, field, send);
}
const useFailure = (field: string) => failures.use()[`${use(Owner).id}.${field}`];

export const Title = ({ title, children }: { title?: string; children: string }) => (
  <h2 title={title} className="mb-2 shrink-0 text-xs font-medium text-muted-foreground">{children}</h2>
);

/** What a save that failed says, under what it was for. */
export function Failed({ field, className = "px-3.5 pb-2.5" }: { field: string; className?: string }) {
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
        <span className="flex min-w-0 flex-1 flex-col py-1">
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

/** A page's name, typed over in place. */
export const NAME = "app-no-drag h-10 max-w-full min-w-24 rounded-control px-2 text-2xl font-semibold tracking-tight text-chat-title outline-none field-sizing-content placeholder:text-faint-foreground hover:bg-fill-subtle focus:bg-fill-subtle";

/** A name and what's wrong with it: empty, the last one stays. */
export function NameField({ text, label, onText, ...props }: { text: string; label: string; onText: (text: string) => void; onBlur: () => void; onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void }) {
  const empty = !text.trim();
  return (
    <div data-field="name" className="flex min-w-0 flex-col items-start gap-0.5">
      <input {...props} aria-label={label} value={text} maxLength={80} spellCheck={false} aria-invalid={empty} onChange={(event) => onText(event.currentTarget.value)} className={NAME} />
      {empty && (
        <p role="alert" className="px-2 text-xs text-destructive">
          Name can't be empty.
        </p>
      )}
      <Failed field="name" className="px-2" />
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
