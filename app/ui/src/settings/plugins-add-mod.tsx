import { useState } from "react";

import { Button } from "../components/button";
import { Checkbox } from "../components/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { Radio, RadioGroup } from "../components/radio";
import { Segmented } from "../components/segmented";
import { RowText, SettingsCard } from "../components/settings-card";
import { Folder, Spinner, X } from "../icons";
import { errorText } from "../onboarding/api";
import type { ModsPageData } from "../../../shared/mods";
import type { Scope } from "../../../shared/plugins";
import type { ModActions } from "./plugins-integrations";

/** Dialog for adding an external integration from a local folder or GitHub repo, with trust warning. */
export function AddIntegrationDialog({
  projects,
  actions,
  onAdded,
  onClose,
}: {
  projects: { id: string; name: string }[];
  actions: ModActions;
  onAdded: (next: ModsPageData) => void;
  onClose: () => void;
}) {
  const [from, setFrom] = useState<"folder" | "github">("folder");
  const [folder, setFolder] = useState<string | null>(null);
  const [repo, setRepo] = useState("");
  const [some, setSome] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = from === "folder" ? Boolean(folder) : repo.trim().includes("/");
  const submit = () => {
    setBusy(true);
    setError(null);
    const scope: Scope = some ? { projects: some } : { all: true };
    const draft = from === "folder" ? { folder: folder ?? "", scope } : { source: repo.trim(), scope };
    actions
      .add(draft)
      .then((next) => {
        onAdded(next);
        onClose();
      })
      .catch((cause: unknown) => setError(errorText(cause)))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-dialog="add-integration" showCloseButton={false} frame="project-dialog max-w-project-dialog gap-6 overflow-y-auto p-6">
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <DialogTitle className="min-w-0 flex-1">Add an extension</DialogTitle>
            <DialogClose render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Close" />}>
              <X />
            </DialogClose>
          </div>
          <DialogDescription>Extensions live in Brigadier's own mods folder and can add a command, skills or an MCP server. Install only extensions you trust.</DialogDescription>
        </div>
        <div className="flex flex-col gap-4">
          <Segmented
            label="Source"
            value={from}
            options={[
              { value: "folder", label: "Local folder" },
              { value: "github", label: "GitHub repo" },
            ]}
            onChange={(next) => setFrom(next)}
          />
          {from === "folder" ? (
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-quiet-foreground">{folder ?? "A folder containing mod.json"}</span>
              <Button variant="soft" size="sm" onClick={() => void actions.pickFolder().then((picked) => picked && setFolder(picked), (cause) => setError(errorText(cause)))}>
                Choose folder…
              </Button>
            </div>
          ) : (
            <Input value={repo} placeholder="owner/repo" onChange={(event) => setRepo(event.target.value)} className="h-8 font-mono text-xs" />
          )}
          <RadioGroup aria-label="Where it's on" value={some ? "some" : "all"} onValueChange={(next) => setSome(next === "some" ? projects.map((project) => project.id) : null)}>
            <SettingsCard>
              <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
                <Radio value="all" className="mt-0.5" />
                <RowText title="All projects" line="On in every project, and in new ones you add." />
              </label>
              <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
                <Radio value="some" disabled={projects.length === 0} className="mt-0.5" />
                <RowText title="Only some projects" line="On only in the projects you pick." />
              </label>
              {some &&
                projects.map((project) => (
                  <label key={project.id} className="flex cursor-pointer items-center gap-3 py-2.5 ps-11 pe-4">
                    <Checkbox checked={some.includes(project.id)} onCheckedChange={(on) => setSome(on ? [...some, project.id] : some.filter((id) => id !== project.id))} />
                    <Folder aria-hidden className="size-icon-md text-quiet-foreground" />
                    <span className="text-label">{project.name}</span>
                  </label>
                ))}
            </SettingsCard>
          </RadioGroup>
          <p className="text-xs text-quiet-foreground">External extension commands always follow each chat's permission level (Ask, Auto or Full).</p>
          <ErrorLine error={error} />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready || busy || some?.length === 0} onClick={submit}>
            {busy && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
            {busy ? "Installing…" : "Install"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
