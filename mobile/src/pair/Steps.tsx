import type { At } from "../../App";
import type { Mac } from "../../modules/link";
import { Notice, PROBLEMS } from "../Notice";
import { Code } from "./Code";
import { Connect } from "./Connect";
import { Help } from "./Help";
import { type Card, type Fix, PairCard } from "./PairCard";
import { Scan } from "./Scan";
import { Welcome } from "./Welcome";

export type PairStep = "welcome" | "connect" | "scan" | "code";

type Props = {
  at: At;
  base: At["at"];
  card: Card | null;
  scans: number;
  found?: string;
  sample: boolean;
  sheeted: boolean;
  step: (next: PairStep) => void;
  backFromHelp: () => void;
  backFromNotice: () => void;
  onClose: () => void;
  onHelp: () => void;
  onScanBrowse: () => void;
  onScanned: (url: string) => boolean;
  onCode: (code: string) => void;
  onConnected: (mac: Mac) => void;
  onFix: (fix: Fix) => void;
};

/** The onboarding and pairing steps, plus the active pairing card overlay. */
export function PairSteps({
  at,
  base,
  card,
  scans,
  found,
  sample,
  sheeted,
  step,
  backFromHelp,
  backFromNotice,
  onClose,
  onHelp,
  onScanBrowse,
  onScanned,
  onCode,
  onConnected,
  onFix,
}: Props) {
  return (
    <>
      {base === "welcome" && <Welcome onContinue={() => step("connect")} onHelp={onHelp} />}
      {base === "connect" && (
        <Connect
          found={found}
          paused={!!card}
          onClose={sheeted ? onClose : undefined}
          onBack={sheeted ? undefined : () => step("welcome")}
          onHelp={onHelp}
          onScan={() => {
            onScanBrowse();
            step("scan");
          }}
          onCode={() => {
            onScanBrowse();
            step("code");
          }}
        />
      )}
      {base === "scan" && <Scan key={scans} sample={sample} paused={!!card} onClose={onClose} onCode={() => step("code")} onScanned={onScanned} />}
      {base === "code" && <Code paused={!!card} onBack={() => step("connect")} onCode={onCode} />}
      {at.at === "help" && <Help onBack={backFromHelp} />}
      {at.at === "notice" && !card && <Notice {...PROBLEMS[at.problem]} action={at.retry ? "Try again" : "Back"} onPress={at.retry ?? backFromNotice} />}
      {card && (
        <PairCard
          card={card}
          onClose={card.at === "connected" ? () => onConnected(card.mac) : onClose}
          onHelp={onHelp}
          onFix={onFix}
        />
      )}
    </>
  );
}
