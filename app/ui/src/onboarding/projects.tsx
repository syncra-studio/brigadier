import type { ReactNode } from "react";

import type { Source } from "../projects/store";
import { HERE, StepFooter, StepHeader } from "./parts";
import { useProjectSources } from "./sources";

/** Onboarding's Projects step: the sources [D676], and a button that adds what's picked and moves to Extensions. */
export function ProjectsStep({ source, offline, onBack, onContinue }: { source: Source; offline: boolean; onBack: () => void; onContinue: () => void }) {
  return (
    <ProjectSources
      source={source}
      offline={offline}
      onBack={onBack}
      onDone={() => (onContinue(), Promise.resolve())}
      header={<StepHeader title="What should we work on?" description={`Pick folders on ${HERE} or repositories from any of your GitHub accounts, or start a new one.`} />}
      inset="mt-10 pb-6"
      one="Continue with"
      none="Continue without a project"
    />
  );
}

/**
 * The sources under a header, the hint and one button: onboarding's Projects step and the Add project sheet. The button
 * says `one` and the name for a single pick, `none` with nothing picked (no `none`: it waits for a pick).
 */
export function ProjectSources({ header, inset, one, none, ...sources }: Parameters<typeof useProjectSources>[0] & { header: ReactNode; inset: string; one: string; none?: string; onBack?: () => void }) {
  const { body, total, single, hint, adding, cloning, disabled, finish } = useProjectSources(sources);
  const label = adding ? (cloning ? "Cloning…" : "Adding…") : total > 1 ? `Add ${total} projects` : single ? `${one} ${single.name}` : (none ?? one);
  return (
    <div className="onboarding-step flex min-h-0 flex-1 flex-col">
      {header}
      <div className={`flex min-h-0 flex-1 flex-col px-6 ${inset}`}>
        <div className="mx-auto flex min-h-0 w-full max-w-onboarding flex-1 flex-col">{body}</div>
      </div>
      <StepFooter onBack={sources.onBack} count={hint} primary={{ label, onClick: () => void finish(), disabled: disabled || (!none && total === 0), busy: adding }} />
    </div>
  );
}
