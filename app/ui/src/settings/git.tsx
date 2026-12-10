import { useEffect, useRef, useState } from "react";

import { ModelPicker, type ModelChoice, type ModelGroup } from "../components/composer/model-picker";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { Select, SelectTrigger } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Textarea } from "../components/textarea";
import { useDaemon } from "../daemon";
import { errorText, run, setProfile, useAgents, useProfile } from "../onboarding/api";
import { asGroups } from "../session/model";
import { setSetting, useSettings } from "./api";
import { SwitchRow, useSave } from "./general";
import { SettingsPage, SettingsSection } from "./parts";
import { GIT_ROWS, GIT_STYLES, type GitStyle } from "../../../shared/settings";

export { GIT_ROWS };

/** Settings › Git: commit messages, pull requests and branch naming. */
export function GitPage() {
  return (
    <SettingsPage title="Git" description="How Brigadier and its agents write commit messages and pull requests, and name new branches.">
      <GitSections />
    </SettingsPage>
  );
}

/** Typing in Custom's instructions saves itself once it pauses this long. */
const AUTOSAVE_MS = 800;

/** Git, the old app's page [D1224, D2004], now Configuration's last sections: Write with, the commit and pull request styles, co-author lines, the branch prefix. */
export function GitSections() {
  const settings = useSettings().value;
  const commitRules = useSave();
  const omit = useSave();
  return (
    <>
      <SettingsSection title="Messages">
        <SettingsCard>
          <WriterRow />
          {settings && <SwitchRow row={GIT_ROWS.commitRules} checked={settings.commit_rules} save={commitRules} onChange={(on) => setSetting("commit_rules", on)} />}
        </SettingsCard>
        {settings && (
          <>
            <SettingsCard>
              <StyleRow setting="commit_style" row={GIT_ROWS.commitStyle} value={settings.commit_style} what="commits" />
              {settings.commit_style === "custom" ? (
                <InstructionsBox setting="commit_instructions" label={GIT_ROWS.commitInstructions.label} saved={settings.commit_instructions} placeholder="Add commit message guidance…" />
              ) : (
                // Search finds the instructions here, by the style that shows them.
                <div data-setting={GIT_ROWS.commitInstructions.label} />
              )}
              <SwitchRow row={GIT_ROWS.omitAiCoauthors} checked={settings.omit_ai_coauthors} save={omit} onChange={(on) => setSetting("omit_ai_coauthors", on)} />
            </SettingsCard>
            <SettingsCard>
              <StyleRow setting="pr_style" row={GIT_ROWS.prStyle} value={settings.pr_style} what="pull requests" />
              {settings.pr_style === "custom" ? (
                <InstructionsBox setting="pr_instructions" label={GIT_ROWS.prInstructions.label} saved={settings.pr_instructions} placeholder="Add pull request guidance…" />
              ) : (
                // Search finds the instructions here, by the style that shows them.
                <div data-setting={GIT_ROWS.prInstructions.label} />
              )}
            </SettingsCard>
          </>
        )}
      </SettingsSection>
      {settings && (
        <SettingsSection title="Branches">
          <SettingsCard>
            <BranchPrefixRow saved={settings.branch_prefix} />
          </SettingsCard>
        </SettingsSection>
      )}
    </>
  );
}

/** Commit messages or Pull requests: follow the repository, Conventional Commits, or Custom instructions. */
function StyleRow({ setting, row, value, what }: { setting: "commit_style" | "pr_style"; row: { label: string; description: string }; value: GitStyle; what: string }) {
  const save = useSave();
  return (
    <SettingsRow label={row.label} description={row.description} error={save.error}>
      <Select<GitStyle> label={row.label} value={value} options={GIT_STYLES(what)} onChange={(style) => save.run(() => setSetting(setting, style))} />
    </SettingsRow>
  );
}

/** Custom's instructions, saved by themselves once typing pauses and when the box goes; Rust's copy shows when there's no edit. */
function InstructionsBox({ setting, label, saved, placeholder }: { setting: "commit_instructions" | "pr_instructions"; label: string; saved: string; placeholder: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef({ draft, saved });
  latest.current = { draft, saved };
  const save = () => {
    const { draft, saved } = latest.current;
    if (draft === null) return;
    setDraft(null);
    if (draft === saved) return;
    setError(null);
    setSetting(setting, draft).catch((cause) => {
      setError(errorText(cause));
      setDraft((now) => now ?? draft);
    });
  };
  useEffect(() => {
    if (draft === null) return;
    const timer = setTimeout(save, AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [draft]);
  // Leaving the page, or picking another style, saves what was typed.
  useEffect(() => save, []);
  return (
    <div data-setting={label} className="flex flex-col gap-1 px-4 pb-3">
      <Textarea aria-label={label} value={draft ?? saved} placeholder={placeholder} rows={4} onChange={(event) => setDraft(event.target.value)} />
      <ErrorLine error={error} />
    </div>
  );
}

/** The prefix of new branches, as typed; Rust checks it by git's rules on Enter or leaving, and says why it refused. */
function BranchPrefixRow({ saved }: { saved: string }) {
  const [typed, setTyped] = useState<string | null>(null);
  const save = useSave();
  const commit = () => {
    if (typed === null) return;
    if (typed === saved) return setTyped(null);
    // Typing on while it saves keeps what's typed since.
    save.run(() => setSetting("branch_prefix", typed).then(() => setTyped((now) => (now === typed ? null : now))));
  };
  return (
    <SettingsRow label={GIT_ROWS.branchPrefix.label} description={GIT_ROWS.branchPrefix.description} error={save.error}>
      <Input
        aria-label={GIT_ROWS.branchPrefix.label}
        className="font-mono"
        value={typed ?? saved}
        placeholder="No prefix"
        spellCheck={false}
        aria-invalid={save.error ? true : undefined}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          // Esc puts the saved prefix back rather than leaving Settings.
          if (event.key === "Escape" && typed !== null) {
            event.stopPropagation();
            setTyped(null);
          }
        }}
      />
    </SettingsRow>
  );
}

/**
 * "Write with": one model from Rust's catalog of each agent's models, saved by Rust once any is known [D1224, D2022]. A
 * pick shows at once and goes back with Rust's words if refused [D30].
 */
function WriterRow() {
  const profile = useProfile().value;
  const saved = profile?.git_writer ?? null;
  const [groups, setGroups] = useState<ModelGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const online = Boolean(useDaemon().daemon);
  const agents = useAgents().list;
  useEffect(() => {
    if (!online) return;
    let live = true;
    setError(null);
    run(["models"]).then((reply) => {
      if (live) setGroups(asGroups(reply.groups));
    }, (cause) => {
      if (live) setError(errorText(cause));
    });
    return () => { live = false; };
  }, [online, agents]);
  // None saved yet (no agent was ready): Rust saves its first choice now that the models are known.
  const unsaved = profile !== undefined && saved === null;
  useEffect(() => {
    if (groups && unsaved) void setProfile([], {}).catch((cause) => setError(errorText(cause)));
  }, [groups, unsaved]);
  const save = (writer: { backend: string; model: string }) => {
    setError(null);
    setProfile(["--git-writer", JSON.stringify(writer)], { git_writer: writer }).catch((cause) => setError(errorText(cause)));
  };
  const usable = groups?.filter((group) => !group.unavailable && group.models.length > 0) ?? [];
  const offered = saved !== null && usable.some((group) => group.provider === saved.backend && group.models.some((model) => model.id === saved.model));
  // A saved model made unavailable stays saved; the session's own agent writes meanwhile.
  const gone = saved !== null && groups !== null && !offered;
  const value: ModelChoice | null = saved && { provider: saved.backend, model: saved.model, effort: null };
  const name = saved ? (groups?.find((group) => group.provider === saved.backend)?.models.find((model) => model.id === saved.model)?.name ?? saved.model) : groups ? "No models yet" : "";
  return (
    <SettingsRow label={GIT_ROWS.writer.label} description={gone ? "Not available now, so the session's own agent writes them on its light model" : GIT_ROWS.writer.description} error={error}>
      {usable.length > 0 && value ? (
        <ModelPicker
          groups={usable}
          value={value}
          onChange={(choice) => save({ backend: choice.provider, model: choice.model })}
          asksSwitch={false}
          efforts={false}
          trigger={({ children, ...props }) => (
            <SelectTrigger {...props} label={GIT_ROWS.writer.label}>
              {children}
            </SelectTrigger>
          )}
        />
      ) : (
        <SelectTrigger label={GIT_ROWS.writer.label} disabled>
          {name}
        </SelectTrigger>
      )}
    </SettingsRow>
  );
}
