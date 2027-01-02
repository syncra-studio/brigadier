import { type ComponentType, type ReactNode, useId, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { Segment, SegmentedRoot } from "../components/segmented";
import { FolderOpen, Globe, type IconProps, Plus, Spinner, Terminal, ToolsSkills, X } from "../icons";
import { errorText } from "../onboarding/api";
import { type Access as At, EVERYWHERE } from "./plugins";
import { Access, type Places } from "./plugins-access";
import { type Draft, draftOf, VAULT } from "./plugins-dialogs";
import { keyName, readOwn } from "./plugins-things";

type Way = "skill" | "command" | "address";
type Row = { id: number; name: string; value: string };

const WAYS: { way: Way; name: string; line: string; icon: ComponentType<IconProps>; mark: string; tone: string }[] = [
  { way: "skill", name: "Skill", line: "A folder with a SKILL.md in it", icon: ToolsSkills, mark: "rounded-capsule bg-group-purple text-chat-title", tone: "bg-group-purple" },
  { way: "command", name: "Server on this computer", line: "A command starts it", icon: Terminal, mark: "rounded-nav bg-surface-under text-group-orange", tone: "bg-group-orange" },
  { way: "address", name: "Server at an address", line: "You have its link", icon: Globe, mark: "rounded-nav bg-surface-under text-group-cyan", tone: "bg-group-cyan" },
];

/** Add your own: its page as it will be, filled in by you. What it is on the left, who has it and where on the right. */
export function AddPage({ places, pickFolder, onAdd, onClose }: { places: Places; pickFolder: () => Promise<string | null>; /** Adds it and goes to its page. */ onAdd: (draft: Draft, at: At) => Promise<void>; onClose: () => void }) {
  const id = useId();
  const [way, setWay] = useState<Way>("skill");
  const [folder, setFolder] = useState<string | null>(null);
  const [text, setText] = useState({ command: "", address: "" });
  const [named, setNamed] = useState<string | null>(null); // Typed by hand; else it follows the command or address.
  const [rows, setRows] = useState<Row[]>([]);
  const [at, setAt] = useState(EVERYWHERE);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const line = way === "skill" ? "" : text[way].trim();
  const said = way === "skill" ? (folder?.split(/[\\/]/).filter(Boolean).pop() ?? "") : line ? (readOwn(line, true)?.name ?? "") : "";
  const name = (named ?? said).trim();
  const wrong = way === "address" && line.includes(" ") ? "An address has no spaces in it. A command goes under “Server on this computer”." : way === "address" && line.length > 8 && !/^https?:\/\/./.test(line) ? "An address starts with https://" : null;
  const ready = way === "skill" ? Boolean(folder) : Boolean(name && line && !wrong);
  const { icon: Icon, tone, name: kind } = WAYS.find((each) => each.way === way)!;
  const choose = () => pickFolder().then((next) => next && (setFolder(next), setError(null)), (cause: unknown) => setError(errorText(cause)));
  const add = () => {
    if (!ready || adding) return;
    setAdding(true);
    setError(null);
    onAdd(draftOf(way === "skill" ? { kind: "skill", folder } : { kind: "server", remote: way === "address", name: keyName(name), url: line, command: line, values: rows }), at).catch((cause: unknown) => (setAdding(false), setError(errorText(cause))));
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        add();
      }}
      className="addon-columns"
    >
      <div className="flex min-w-0 flex-col">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-4">
          <span aria-hidden className={cx("grid size-20 shrink-0 place-items-center rounded-overlay text-chat-title", tone)}>
            <Icon className="size-10" />
          </span>
          <div className="min-w-0 flex-1 basis-60">
            <h1 className="truncate text-page-title font-semibold">{name || "Add your own"}</h1>
            <p className="mt-0.5 truncate text-sm text-muted-foreground">{name ? kind : "A skill you wrote, or a server you run or know"}</p>
          </div>
          <span className="flex items-center gap-1.5">
            <Button variant="ghost" className="text-muted-foreground" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready || adding}>
              {adding ? <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Plus aria-hidden />}
              Add
            </Button>
          </span>
        </div>
        <ErrorLine error={error} className="mt-5" />

        <fieldset disabled={adding} className="contents">
          <SegmentedRoot
            aria-label="What you’re adding"
            value={[way]}
            onValueChange={([next]) => {
              if (!next) return;
              setWay(next as Way);
              setNamed(null);
              setRows([]);
              setError(null);
            }}
            className="mt-9 grid grid-cols-1 gap-2.5 @card-one-row:grid-cols-3"
          >
            {WAYS.map((each) => (
              <Segment key={each.way} value={each.way} className="group/way flex cursor-pointer flex-col items-start rounded-overlay bg-card p-4 text-start ring-inset hover:bg-popover focus-visible:focus-ring data-pressed:ring-2 data-pressed:ring-foreground">
                <span aria-hidden className={cx("mb-4 grid size-10 place-items-center", each.mark)}>
                  <each.icon className="size-5" />
                </span>
                <span className="text-sm font-semibold">{each.name}</span>
                <span className="mt-0.5 text-xs text-muted-foreground">{each.line}</span>
              </Segment>
            ))}
          </SegmentedRoot>

          {way === "skill" ? (
            <section className="mt-9">
              <h2 className="mb-3 text-lg font-semibold">Its folder</h2>
              <div className="flex h-14 items-center gap-3 border-y border-divider text-sm">
                <FolderOpen aria-hidden className={cx("size-4.5 shrink-0", folder ? "text-group-blue" : "text-faint-foreground")} />
                <span title={folder ?? undefined} className={cx("min-w-0 flex-1 truncate", folder ? "font-medium" : "text-muted-foreground")}>
                  {folder ?? "The folder that holds its SKILL.md"}
                </span>
                <Button variant={folder ? "soft" : "outline"} size="sm" onClick={() => void choose()}>
                  {folder ? "Change" : "Choose folder…"}
                </Button>
              </div>
            </section>
          ) : (
            <section key={way} className="mt-9 flex flex-col gap-3.5">
              <h2 className="text-lg font-semibold">{way === "command" ? "How it starts" : "Where it is"}</h2>
              <Field id={`${id}-line`} label={way === "command" ? "Command" : "Address"}>
                <Input id={`${id}-line`} autoFocus spellCheck={false} aria-invalid={Boolean(wrong)} value={text[way]} placeholder={way === "command" ? "npx -y @example/tickets-mcp" : "https://mcp.example.com/mcp"} onChange={(event) => setText({ ...text, [way]: event.target.value })} />
              </Field>
              <ErrorLine error={wrong} />
              <Field id={`${id}-name`} label="Name">
                <Input id={`${id}-name`} spellCheck={false} value={named ?? said} placeholder="Fills in by itself" onChange={(event) => setNamed(event.target.value)} />
              </Field>
              <Values label={way === "command" ? "Values" : "Headers"} one={way === "command" ? "value" : "header"} rows={rows} onChange={setRows} />
              <p className="mt-2 border-t border-divider pt-4 text-sm text-muted-foreground">
                {way === "command" ? "Your agents start this on your computer, with your permissions. Add only what you trust." : "If it asks you to sign in, your browser opens once you add it."}
              </p>
            </section>
          )}
        </fieldset>
      </div>

      <aside className="flex min-w-0 flex-col gap-8 pt-1 text-sm">
        <Access at={at} places={places} onChange={(change) => setAt((now) => ({ ...now, ...change }))} />
      </aside>
    </form>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <label htmlFor={id} className="w-24 shrink-0 text-sm text-muted-foreground">
        {label}
      </label>
      {children}
    </div>
  );
}

/** A command's environment values or an address's headers, each value hidden as it's typed. */
function Values({ label, one, rows, onChange }: { label: string; one: string; rows: Row[]; onChange: (rows: Row[]) => void }) {
  const set = (row: Row, change: Partial<Row>) => onChange(rows.map((each) => (each.id === row.id ? { ...each, ...change } : each)));
  return (
    <div className="flex items-start gap-3">
      <span className="w-24 shrink-0 pt-1.5 text-sm text-muted-foreground">{label}</span>
      <div role="group" aria-label={label} className="flex min-w-0 flex-1 flex-col gap-2">
        {rows.map((row) => (
          <div key={row.id} className="flex items-center gap-2">
            <div className="w-2/5 shrink-0">
              <Input autoFocus spellCheck={false} aria-label={`${label} name`} value={row.name} placeholder="Name" onChange={(event) => set(row, { name: event.target.value })} />
            </div>
            <div className="min-w-0 flex-1">
              <Input type="password" aria-label={`${row.name.trim() || "New"} value`} value={row.value} placeholder="Value" onChange={(event) => set(row, { value: event.target.value })} />
            </div>
            <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={`Remove ${row.name.trim() || one}`} onClick={() => onChange(rows.filter((each) => each.id !== row.id))}>
              <X aria-hidden />
            </Button>
          </div>
        ))}
        <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
          <Button variant="soft" size="sm" onClick={() => onChange([...rows, { id: Date.now(), name: "", value: "" }])}>
            <Plus aria-hidden />
            Add a {one}
          </Button>
          <span className="min-w-0 truncate text-xs text-faint-foreground">Kept in {VAULT}</span>
        </div>
      </div>
    </div>
  );
}
