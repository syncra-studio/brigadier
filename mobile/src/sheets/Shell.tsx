// A `!` command's output, as the desktop's session/bang-row.tsx shows it opened: "Running", then "Ran", its Shell box
// read every 2 s while it runs, only what changed since the last read, and Stop.
import { Skeleton } from "../Loader";
import { useEffect, useState, useSyncExternalStore } from "react";
import { failure } from "../../../app/shared/session/run";
import { VERBS } from "../../../app/shared/words";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { thread } from "../mac/mac";
import { ErrorLine } from "../thread/rows/parts";
import { ShellBox } from "../thread/rows/tool";
import { Sheet } from "./Sheet";

export function ShellOutput({ id, cmd, command, onClose }: { id: string; cmd: string; command: string; onClose: () => void }) {
  const { run } = forMac();
  const [out, setOut] = useState<{ output: string; running: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  // How it ended, from its row in the thread.
  const item = useSyncExternalStore(thread.subscribe, () => thread.get()?.session?.items.find((each) => each.kind === "shell" && each.cmd === cmd));
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The text shown and its place in the output; an older Mac app gives no place, so it's always asked for the whole.
    let had = "";
    let at: number | undefined;
    const read = () =>
      void run(["shell", id, "output", cmd, ...(at === undefined ? [] : [String(at)])]).then((reply) => {
        if (!live) return;
        if (!reply.ok) {
          // Another Mac app since, one that takes no place: read whole.
          const lost = reply.error === "closed" || reply.error === "timeout";
          if (!lost && at !== undefined) return (at = undefined), read();
          setError(failure(reply));
          // A lost reply changed nothing here: asked again from the same place until the Mac is back.
          if (lost) timer = setTimeout(read, 2000);
          return;
        }
        setError(null);
        const kept: [number, number] | undefined = reply.kept;
        had = (kept ? String(reply.head) + had.slice(...kept) : "") + String(reply.output ?? "");
        at = reply.at;
        setOut({ output: had, running: reply.running === true });
        if (reply.running) timer = setTimeout(read, 2000);
      });
    read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, cmd]);
  const stop = () => {
    setStopping(true);
    void run(["shell", id, "stop", cmd]).then((reply) => {
      if (reply.ok) return;
      setStopping(false);
      setError(failure(reply));
    });
  };
  const ended = item?.kind === "shell" && item.progress !== "running" ? item : null;
  return (
    <Sheet title={VERBS.run[out?.running === false ? 1 : 0]} onClose={onClose} footer={out?.running ? <DialogButton title={stopping ? "Stopping…" : "Stop"} variant="secondary-destructive" size="lg" disabled={stopping} onPress={stop} /> : undefined}>
      {out ? <ShellBox keep={`${cmd}:sheet`} command={command} output={out.output} progress={out.running ? "running" : (ended?.progress ?? "done")} exitCode={ended?.exitCode ?? null} /> : !error && <Skeleton words="Reading output…" />}
      <ErrorLine error={error} />
    </Sheet>
  );
}
