import { useRef, useState } from "react";

import { MAX_RULE, ROUTING_ROWS, type Rule, ruleTitle } from "../../../shared/routing";
import { Button } from "../components/button";
import { named } from "../components/composer/model-keys";
import { effortLabel, type ModelChoice, type ModelGroup, ModelPicker } from "../components/composer/model-picker";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../components/menu";
import { SettingsCard } from "../components/settings-card";
import { Plus, X } from "../icons";
import { SettingsSection } from "./parts";

const NOTHING: ModelChoice = { provider: "", model: "", effort: null };

/** What a rule is, whatever its title reads as: two agents' models can share a name. */
const keyOf = (rule: Rule) => JSON.stringify(rule, ["never", "agent", "model", "effort", "custom"]);

/** Every effort an agent's models list (every agent's, for `groups` of all), in their order. */
const effortsOf = (groups: readonly ModelGroup[]) => [...new Set(groups.flatMap((group) => group.models.flatMap((model) => model.efforts)))];

/**
 * Rules, the old app's card: each rule a row with × to remove it. Add rule opens a menu: "Never use a model…" (the
 * shared model picker), "Never above an effort…" (every agent's efforts, or one agent's), both exact [D338, D341],
 * or "Write your own…", a line under the rows that leads read.
 */
export function Rules({ rules, groups, error, onSave }: { rules: readonly Rule[]; groups: ModelGroup[]; error: string | null; onSave: (rules: Rule[]) => Promise<boolean> }) {
  const button = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  /** The model picker was asked for: it takes the focus, so the closing menu gives it to nothing. */
  const picking = useRef(false);
  const [asked, setAsked] = useState(0);
  const [picked, setPicked] = useState<ModelChoice>(NOTHING);
  /** The user's own rule being written; null while none is. */
  const [own, setOwn] = useState<string | null>(null);
  const set = groups.filter((group) => !group.unavailable && group.models.length > 0);
  const title = (rule: Rule) => ruleTitle(rule, groups, (agent, model) => named(groups, agent, model));
  const add = async (rule: Rule) => rules.some((other) => keyOf(other) === keyOf(rule)) || onSave([...rules, rule]);
  const addOwn = async () => {
    const custom = own?.trim();
    if (!custom) return;
    setOwn(null);
    // Refused, the words come back to change.
    if (!(await add({ custom }))) setOwn(custom);
  };
  const scopes = [{ agent: null, label: "Every agent", efforts: effortsOf(set) }, ...set.map((group) => ({ agent: group.provider, label: group.label, efforts: effortsOf([group]) }))];
  return (
    <SettingsSection
      title={ROUTING_ROWS.rules.label}
      setting={ROUTING_ROWS.rules.label}
      description={ROUTING_ROWS.rules.description}
      actions={
        <DropdownMenu onOpenChange={(open) => open && (picking.current = false)}>
          <DropdownMenuTrigger render={<Button ref={button} variant="soft" size="sm" data-slot="add-rule" />}>
            <Plus aria-hidden />
            Add rule
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" finalFocus={() => !picking.current && (input.current ?? true)}>
            <DropdownMenuItem
              onClick={() => {
                picking.current = true;
                setAsked((count) => count + 1);
              }}
            >
              Never use a model…
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Never above an effort…</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {scopes.map((scope) => (
                  <DropdownMenuSub key={scope.agent ?? ""}>
                    <DropdownMenuSubTrigger>{scope.label}</DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      {scope.efforts.map((effort) => (
                        <DropdownMenuItem key={effort} onClick={() => void add({ never: "above", effort, agent: scope.agent })}>
                          {effortLabel(effort)}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem onClick={() => setOwn((words) => words ?? "")}>Write your own…</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      }
    >
      <ModelPicker
        groups={groups}
        value={picked}
        asked={asked}
        anchor={button}
        asksSwitch={false}
        efforts={false}
        onChange={(choice) => {
          setPicked(choice);
          void add({ never: "model", agent: choice.provider, model: choice.model });
        }}
        onClose={() => setPicked(NOTHING)}
      />
      {(rules.length > 0 || own !== null) && (
        <SettingsCard inset data-slot="routing-rules">
          {rules.map((rule) => {
            const words = title(rule);
            return (
              <div key={keyOf(rule)} data-slot="routing-rule" className="flex items-center gap-3 py-3.5">
                <span className="min-w-0 flex-1 text-label wrap-anywhere text-foreground">{words}</span>
                <button
                  type="button"
                  aria-label={`Remove “${words}”`}
                  onClick={() => void onSave(rules.filter((other) => other !== rule))}
                  className="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
                >
                  <X aria-hidden className="size-3.75" />
                </button>
              </div>
            );
          })}
          {own !== null && (
            <form
              data-slot="own-rule"
              className="flex items-center gap-2 py-3"
              onSubmit={(event) => {
                event.preventDefault();
                void addOwn();
              }}
            >
              <Input
                ref={input}
                autoFocus
                aria-label="Your rule"
                placeholder="Ask me before starting more than three workers"
                maxLength={MAX_RULE}
                value={own}
                onChange={(event) => setOwn(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return;
                  event.stopPropagation();
                  setOwn(null);
                }}
              />
              <Button type="button" variant="ghost" size="sm" onClick={() => setOwn(null)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={!own.trim()}>
                Add
              </Button>
            </form>
          )}
        </SettingsCard>
      )}
      <ErrorLine error={error} />
    </SettingsSection>
  );
}
