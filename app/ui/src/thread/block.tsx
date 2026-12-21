import { cx } from "../components/cx";
import { Chevron, ROW, StepIcon, STEPS, TOGGLE } from "../components/thread/activity-row";
import { Body } from "../components/thread/body";
import { Mcp } from "../icons";
import { duration } from "../../../shared/words";
import { TeamRow } from "../workers/live";
import { SubagentRow } from "../workers/subagents";
import { type BlockLine, blockWords, isStep, loneStep, shownSteps } from "./blocks";
import type { StepLine } from "./lines";

function Step({ step: { item, turn, batch }, bare }: { step: StepLine; bare: boolean }) {
  if (item.kind === "team" || item.kind === "team_step") return <TeamRow item={item} />;
  if (batch) return <SubagentRow items={batch} />;
  return <Body item={item} turn={turn} step={bare} actions={false} />;
}

/**
 * The work between two replies as one row: what it did and how long it took, opening to its steps in order. While it
 * runs its newest steps show under it, until a click opens or shuts it. `open`: what the user's click last made it.
 */
export function Block({ block, open, onToggle }: { block: BlockLine; open: boolean | undefined; onToggle: (id: string, open: boolean) => void }) {
  const only = loneStep(block);
  if (only) return <Step step={only} bare={false} />;
  const { words, kind, mcp } = blockWords(block);
  const shown = shownSteps(block, open);
  const count = block.steps.filter(isStep).length;
  const ended = block.kind === "stopped" || block.kind === "failed" ? `, ${block.kind}${block.ms === undefined ? "" : ` after ${duration(block.ms)}`}` : block.ms === undefined ? "" : `, ${duration(block.ms)}`;
  const more = block.live ? count > shown.length && ` · ${count} steps` : `${ended}${block.denied ? ` · ${block.denied} denied` : ""}`;
  return (
    <div data-slot="work-block" className="flex min-w-0 flex-col">
      {/* A running block showing only its newest steps opens to them all; one already whole shuts. */}
      <button type="button" aria-expanded={shown.length > 0 && shown.length === block.steps.length} onClick={() => onToggle(block.id, shown.length < block.steps.length)} className={cx(ROW, TOGGLE)}>
        <StepIcon kind={kind} icon={mcp ? Mcp : undefined} />
        <span className="min-w-0 truncate">
          {words}
          {more && <span className="text-row-object tabular-nums">{more}</span>}
        </span>
        <Chevron always />
      </button>
      {shown.length > 0 && (
        <div className={STEPS}>
          {/* Each step marked, for find to go to a match in it. */}
          {shown.map((step) => (
            <div key={step.id} data-step={step.id}>
              <Step step={step} bare={open === true} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
