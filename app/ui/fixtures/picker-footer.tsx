// FIXTURE ONLY: the picker-footer mockup's page, fake data: ?v=B the mockup's B, ?v=real the app's own picker, to compare.
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "../src/components/tooltip";
import type { ModelChoice, ModelGroup } from "../src/components/composer/model-picker";
import { ModelColumns } from "../src/components/composer/model-columns";
import { FixtureColumns, type Variant } from "./picker-footer-columns";
import "../src/theme.css";

const mark = (letter: string) =>
  `<svg viewBox="0 0 16 16"><rect x="0.5" y="0.5" width="15" height="15" rx="4" fill="none" stroke="currentColor"/><text x="8" y="11.5" font-size="9" font-family="sans-serif" font-weight="700" text-anchor="middle" fill="currentColor">${letter}</text></svg>`;
const H = 3_600_000;
const now = Date.now();
const efforts = ["low", "medium", "high", "xhigh"];
const model = (id: string, name: string, legacy = false, fast: string | null = null) => ({ id, name, efforts, defaultEffort: "medium", fast, legacy });

const GROUPS: ModelGroup[] = [
  {
    provider: "alpha",
    label: "Alpha Code",
    mark: mark("A"),
    models: [
      model("a-max-5", "Alpha Max 5", false, "Faster output, higher cost"),
      model("a-pro-5", "Alpha Pro 5"),
      model("a-mini-5", "Alpha Mini 5"),
      model("a-max-4-6", "Alpha Max 4.6"),
      model("a-pro-4-6", "Alpha Pro 4.6"),
      model("a-pro-4-6-1m", "Alpha Pro 4.6 (1M context)"),
      model("a-mini-4-5", "Alpha Mini 4.5"),
      model("a-max-4", "Alpha Max 4", true),
      model("a-pro-4", "Alpha Pro 4", true),
      model("a-pro-3-7", "Alpha Pro 3.7", true),
    ],
    usage: [
      { account: "personal", name: "Personal", limits: [{ name: "5-hour", used: 38, resets: now + 2.4 * H }, { name: "Weekly", used: 22, resets: now + 80 * H }] },
      { account: "work", name: "Work (Team plan)", limits: [{ name: "Weekly", used: 87, resets: now + 30 * H }] },
      { account: "spare", name: "Spare", limits: [{ name: "5-hour", used: null, resets: null }] },
      { account: "lab", name: "Lab", limits: [{ name: "Weekly", used: 10, resets: now + 1 * H }] },
      { account: "ci", name: "CI bot", limits: [{ name: "5-hour", used: 71, resets: now + 4 * H }] },
    ],
  },
  {
    provider: "beta",
    label: "Beta CLI",
    mark: mark("B"),
    models: [model("b-6", "Beta 6", false, "Priority processing"), model("b-6-mini", "Beta 6 Mini"), model("b-5-5", "Beta 5.5", true)],
    usage: [{ account: "me", name: "me@example.com", limits: [{ name: "Weekly", used: 54, resets: now + 51 * H }] }],
  },
  { provider: "gamma", label: "Gamma", mark: mark("G"), models: [], unavailable: "sign-in" },
  { provider: "local", label: "Local models", mark: null, models: [model("q3", "Qwen 3 Coder 30B"), model("ds", "DeepSeek Coder V3")], usage: [] },
];

const VARIANTS: Record<Variant | "REAL", string> = {
  B: "One strip: one line for every account, details on hover; Fast at the right",
  REAL: "The app's own picker (components/composer/model-columns.tsx) with B wired in",
};

function Picker({ variant, start }: { variant: Variant | "REAL"; start: ModelChoice }) {
  const [value, setValue] = useState(start);
  return (
    <div className="rounded-surface bg-menu shadow-overlay">
      {variant === "REAL" ? <ModelColumns groups={GROUPS} value={value} onChange={setValue} close={() => {}} asksSwitch={false} /> : <FixtureColumns variant={variant} groups={GROUPS} value={value} onChange={setValue} close={() => {}} asksSwitch={false} />}
    </div>
  );
}

function Page() {
  const v = (new URLSearchParams(location.search).get("v") ?? "B").toUpperCase() as Variant | "REAL";
  const variant = v in VARIANTS ? v : "B";
  return (
    <TooltipProvider>
      <main className="flex min-h-screen flex-col gap-6 p-6">
        <header>
          <h1 className="text-base font-semibold">Model picker footer · {variant}</h1>
          <p className="text-label text-muted-foreground">{VARIANTS[variant]}. Both pickers are the same height: 10 models or 3.</p>
        </header>
        <div className="flex flex-wrap items-start gap-8">
          <Picker variant={variant} start={{ provider: "alpha", model: "a-max-5", effort: "high", fast: true }} />
          <Picker variant={variant} start={{ provider: "beta", model: "b-6", effort: "medium" }} />
        </div>
      </main>
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Page />);
