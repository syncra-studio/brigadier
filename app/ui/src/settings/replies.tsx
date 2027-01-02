import { type ReactNode, useState } from "react";

import { CONFIGURATION_WORDS } from "../../../shared/settings";
import { cx } from "../components/cx";
import { CARD_SURFACE } from "../components/settings-card";
import "../thread/markdown.css";
import { type Settings, setSetting } from "./api";
import { SwitchRow, useSave } from "./general";

/** Settings › Behavior's replies: how an answer reads with the two switches under it as they stand. */
export function Replies({ settings }: { settings: Settings }) {
  const style = useSave();
  const draw = useSave();
  const styled = settings.reply_style !== false;
  const draws = settings.a2ui !== false;
  return (
    <section aria-label="Replies" className={cx("settings-half", CARD_SURFACE)}>
      <div aria-label="How a reply reads" role="group" className="flex min-w-0 flex-col gap-3 border-b border-divider bg-background p-4">
        <div className="self-end rounded-surface bg-bubble px-3 py-1.5 text-label">How were sign-ins this week?</div>
        {/* Every way it can read lies in one place, so the card keeps its height. */}
        <div className="grid *:col-start-1 *:row-start-1">
          {[true, false].flatMap((plain) =>
            [true, false].map((drawn) => (
              <Way key={`${plain}${drawn}`} on={plain === styled && drawn === draws}>
                {plain ? (
                  <p>Up 24% since Tuesday’s fix.</p>
                ) : (
                  <div>
                    <h3>📊 Weekly Sign-in Analysis</h3>
                    <p>Great question! Let’s dive in — 🚀</p>
                  </div>
                )}
                {drawn ? (
                  <Chart />
                ) : plain ? (
                  <p>Monday 298, Tuesday 304, Wednesday 371, Thursday 388, Friday 402.</p>
                ) : (
                  <ul>
                    <li>
                      ✅ <strong>Mon–Tue:</strong> 298 → 304
                    </li>
                    <li>
                      🚀 <strong>Wed–Fri:</strong> 371 → 402
                    </li>
                  </ul>
                )}
              </Way>
            )),
          )}
        </div>
      </div>
      <div className="settings-rows flex flex-col *:not-first:last:flex-1">
        <SwitchRow row={CONFIGURATION_WORDS.reply_style} checked={styled} save={style} onChange={(on) => setSetting("reply_style", on)} />
        <SwitchRow row={CONFIGURATION_WORDS.a2ui} checked={draws} save={draw} onChange={(on) => setSetting("a2ui", on)} />
      </div>
    </section>
  );
}

const Way = ({ on, children }: { on: boolean; children: ReactNode }) => (
  <div inert={!on} aria-hidden={!on} className="markdown flex flex-col gap-3 text-label transition duration-200 ease-out inert:translate-y-1 inert:opacity-0 motion-reduce:transition-none">
    {children}
  </div>
);

const WEEK = [
  ["Mon", 298, "h-6.25"],
  ["Tue", 304, "h-6.75"],
  ["Wed", 371, "h-11"],
  ["Thu", 388, "h-12"],
  ["Fri", 402, "h-13"],
] as const;

/** The sample's chart: a day under the pointer or the keyboard shows its count. */
function Chart() {
  const [at, setAt] = useState<number | null>(null);
  return (
    <div className="flex flex-col gap-1.5" onMouseLeave={() => setAt(null)}>
      <div className="flex h-13 items-end gap-1.5">
        {WEEK.map(([day, count, height], index) => (
          <button
            key={day}
            type="button"
            aria-label={`${day}, ${count} sign-ins`}
            onMouseEnter={() => setAt(index)}
            onFocus={() => setAt(index)}
            onBlur={() => setAt(null)}
            className={cx("flex-1 rounded-xs transition-opacity focus-visible:focus-ring", height, index < 4 ? "bg-fill-active" : "bg-toggle-on", at !== null && at !== index && "opacity-50")}
          />
        ))}
      </div>
      <div className="flex gap-1.5 text-center text-2xs text-quiet-foreground tabular-nums">
        {WEEK.map(([day, count], index) => (
          <span key={day} className={cx("flex-1", at === index && "text-foreground")}>
            {at === index ? count : day}
          </span>
        ))}
      </div>
    </div>
  );
}
