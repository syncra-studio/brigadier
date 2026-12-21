// The canvas's own name: the feature shown, and the way to the session's others. It sits beside the stage, not in
// it: a press in its menu isn't one on the canvas.
import { featureId, features, statusWords } from "../../../shared/board";
import { boardStatus, statusWaits } from "../../../shared/mockup";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { ChevronDown } from "../icons";
import { setView, useBoard, useSession, useWholeBoard } from "./board";

/** The feature shown, by its title: with others in the session, the menu that switches to them, each with where it stands. */
export function FeaturePill() {
  const session = useSession();
  const shown = useBoard((board) => board);
  const all = features(useWholeBoard(session));
  // Another one waits on the user.
  const waits = all.some((each) => each !== shown && statusWaits(boardStatus(each)));
  if (!shown?.title) return null;
  const title = <span className="min-w-0 truncate">{shown.title}</span>;
  if (all.length < 2) return <div className="canvas-chrome start-3 top-3 flex h-control-md max-w-80 items-center px-3 text-sm font-medium">{title}</div>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        title="Switch feature"
        className="canvas-chrome start-3 top-3 flex h-control-md max-w-80 cursor-pointer items-center gap-1.5 ps-3 pe-2 text-sm font-medium"
      >
        {title}
        <span className="shrink-0 font-normal text-faint-foreground tabular-nums">
          {all.indexOf(shown) + 1} of {all.length}
        </span>
        {waits && <span role="img" aria-label="Another feature waits on you" className="size-1.5 shrink-0 rounded-full bg-link" />}
        <ChevronDown className="size-icon-sm shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuRadioGroup value={String(featureId(shown))} onValueChange={(id) => setView(session, { feature: Number(id), play: null, draft: null, compare: null })}>
          {all.map((each) => (
            <DropdownMenuRadioItem key={featureId(each)} value={String(featureId(each))}>
              <span className="min-w-0 flex-1 truncate">{each.title}</span>
              <span className="max-w-1/2 shrink-0 truncate text-xs text-faint-foreground">{statusWords(boardStatus(each))}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
