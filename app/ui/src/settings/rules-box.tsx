import { useEffect, useRef, useState } from "react";

import { stateOf } from "../../../shared/accounts";
import { CONFIGURATION_WORDS, withNotes } from "../../../shared/settings";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { CARD_SURFACE } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { useOnline } from "../daemon";
import { type Agent, errorText, run, useAgents } from "../onboarding/api";
import { type Settings, setSetting, useTyped } from "./api";
import { SwitchRow, useSave } from "./general";
import { AgentTile } from "./plugins-marks";

const every = new Intl.ListFormat("en");

/** An agent's own rules file from the user's home folder, and every agent that reads it, as Rust found them. */
type RulesFile = { agents: string[]; path: string; text: string };

/** Settings › Behavior's box: the rules every agent reads, their switch, and the agents' own files. */
export function RulesBox({ settings }: { settings: Settings }) {
  const agents = useAgents().list ?? [];
  const on = settings.global_rules;
  const { text, type, saved, error } = useTyped("rules_text", settings.rules_text, (text) => setSetting("rules_text", text), true);
  const rules = useSave();
  const [files, setFiles] = useState<RulesFile[]>([]);
  const [filesError, setFilesError] = useState<string | null>(null);
  const online = useOnline();
  useEffect(() => {
    if (online) run(["settings", "files"]).then((reply) => (setFiles((reply as { files: RulesFile[] }).files), setFilesError(null)), (cause) => setFilesError(errorText(cause)));
  }, [online]);
  const field = useRef<HTMLTextAreaElement>(null);
  const addLine = () => {
    type(`${text}\n`);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(field.current.value.length, field.current.value.length);
    });
  };
  return (
    <section aria-label={CONFIGURATION_WORDS.global_rules.label} className={cx("settings-half", CARD_SURFACE)}>
      {/* A label: a click anywhere in the box is the field's. */}
      <label className={cx("flex min-w-0 flex-col rounded-t-settings border-b border-divider bg-background p-4 has-focus-visible:focus-ring", on ? "cursor-text" : "cursor-not-allowed")}>
        <div className="flex min-h-7.5 items-center gap-2 text-label text-quiet-foreground">
          <span className="flex gap-1">
            {agents.filter((each) => each.enabled && stateOf(each) !== "install").map((each) => (
              <AgentTile key={each.name} agent={each.label} mark={each.mark} />
            ))}
          </span>
          <span className="flex-1">Every agent reads this</span>
          <span role="status" className={cx("text-xs transition-opacity", saved ? "opacity-100" : "opacity-0")}>
            {saved && "Saved"}
          </span>
        </div>
        <div className={cx("flex flex-1 flex-col pt-3 text-lg transition-opacity", !on && "opacity-disabled")}>
          <textarea
            ref={field}
            aria-label="Rules for every agent"
            value={text}
            disabled={!on}
            rows={1}
            placeholder="Never push without asking me."
            spellCheck={false}
            onChange={(event) => type(event.target.value)}
            className="block field-sizing-content w-full cursor-text resize-none bg-transparent text-chat-title outline-none placeholder:text-faint-foreground disabled:cursor-not-allowed"
          />
          {text.trim() && !text.endsWith("\n") && (
            <button type="button" disabled={!on} onClick={addLine} className="flex flex-1 cursor-text items-start text-start text-faint-foreground outline-none hover:text-quiet-foreground focus-visible:text-foreground disabled:cursor-not-allowed">
              Add a rule
            </button>
          )}
        </div>
        <ErrorLine error={error} />
      </label>
      <div className="settings-rows flex flex-col *:not-first:last:flex-1">
        <SwitchRow row={withNotes("global_rules", CONFIGURATION_WORDS.global_rules, agents)} checked={on} save={rules} onChange={(next) => setSetting("global_rules", next)} />
        {(files.length > 0 || filesError) && (
          <SettingsRow label="Each agent’s own file" description="Only its agents read it" error={filesError} className="@max-card-narrow:flex-col @max-card-narrow:items-start">
            {files.length > 0 && (
              <span className={cx("flex max-w-72 flex-wrap gap-1.5 transition-opacity @card-narrow:justify-end", !on && "opacity-disabled")}>
                {files.map((file) => (
                  <FileChip key={file.path} file={file} agents={agents.filter((each) => file.agents.includes(each.name))} onAdd={on ? () => text.includes(file.text) || type([text.trimEnd(), file.text].filter(Boolean).join("\n")) : undefined} />
                ))}
              </span>
            )}
          </SettingsRow>
        )}
      </div>
    </section>
  );
}

/** An agent's own file: opens to what it says, which can join the rules every agent reads. */
function FileChip({ file: { path, text }, agents, onAdd }: { file: RulesFile; agents: Agent[]; onAdd?: () => void }) {
  const [open, setOpen] = useState(false);
  const name = path.slice(path.lastIndexOf("/") + 1);
  const readers = every.format(agents.map((each) => each.label));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={readers ? `${readers}’s ${name}` : name}
        className="inline-flex h-control-sm cursor-pointer items-center gap-2 rounded-capsule border border-divider bg-fill-faint px-2.5 text-label hover:bg-fill-subtle focus-visible:focus-ring data-popup-open:bg-fill-active"
      >
        {agents.map((each) => each.mark && <span key={each.name} aria-hidden className="grid size-icon-sm place-items-center svg:size-full" dangerouslySetInnerHTML={{ __html: each.mark }} />)}
        {name}
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={path} className="w-80">
        <div className="flex max-h-80 flex-col gap-3 p-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-label font-medium">Only {readers || "its agent"} {agents.length > 1 ? "read" : "reads"} this file</span>
            <span className="text-xs break-all text-quiet-foreground">{path}</span>
          </div>
          <p className="min-h-0 overflow-y-auto text-sm break-words whitespace-pre-line">{text}</p>
          <Button variant="soft" size="sm" className="shrink-0 self-start" disabled={!onAdd} onClick={() => (onAdd?.(), setOpen(false))}>
            Add to your rules
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
