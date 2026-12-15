import { useEffect, useRef, useState } from "react";

import { type PermissionLevel, PermissionPicker } from "../components/composer/pickers";
import { errorText, run } from "../onboarding/api";
import { levelsOf, listOf } from "./model";
import { modelScope } from "../../../shared/session/model";
import { newId } from "./store";
import { useRefusal } from "./notices";
import type { LevelRow } from "../../../shared/session/composer";

/**
 * The permission pill a session and Home's draft both mount [D169, D170, D176]: the agent's own levels [D129, D175],
 * Ask locked while the project holds it [D166], Full access behind the kit's confirm only [D189]. An agent with no
 * levels runs as its CLI always has, so there is no pill.
 */
export function LevelPicker({
  levels,
  level,
  held,
  onChange,
  asked,
  select,
}: {
  /** Going up opens its menu: the chat's /permissions [D54]. */
  asked?: number;
  levels: readonly PermissionLevel[];
  /** The level shown: Rust's, or the user's pick until Rust has it. */
  level: PermissionLevel | null;
  held: boolean;
  onChange: (level: PermissionLevel) => void;
  /** Drawn as a select named this, in a form's row. */
  select?: string;
}) {
  if (levels.length === 0) return null;
  return <PermissionPicker value={level ?? levels[0]!} levels={levels} untrusted={held} onChange={onChange} asked={asked} select={select} />;
}

/**
 * The session's permission pill: a pick shows at once and goes to Rust with its op id, settled when the row's
 * `level_op` reaches it; only the newest pick's refusal undoes it, with Rust's words [D30, D40]. It applies from the
 * next turn.
 */
/** Opens the session's permission menu: its `/permissions` [D54]. */
export const askLevel = new EventTarget();

export function SessionLevel({ id, row }: { id: string; row: LevelRow | undefined }) {
  const [pending, setPending] = useState<{ op: string; level: PermissionLevel } | null>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    const ask = () => setAsked((n) => n + 1);
    askLevel.addEventListener("ask", ask);
    return () => askLevel.removeEventListener("ask", ask);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef("");

  if (pending && row?.level_op === pending.op) setPending(null);
  useRefusal(id, "level", error ?? row?.level_refused ?? null, () => setError(null));

  const pick = (level: PermissionLevel) => {
    const op = newId();
    latest.current = op;
    setPending({ op, level });
    setError(null);
    run(["level", id, level, "--op", op]).catch((cause) => {
      if (latest.current !== op) return;
      setPending(null);
      setError(errorText(cause));
    });
  };

  return <LevelPicker levels={levelsOf(row?.levels ?? [], row?.backend, row?.model, listOf(modelScope(id, row)))} level={pending?.level ?? row?.level ?? null} held={row?.held === true} onChange={pick} asked={asked} />;
}
