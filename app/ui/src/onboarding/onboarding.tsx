import { useCallback, useEffect, useRef, useState } from "react";

import { useDaemon } from "../daemon";
import { newSession } from "../home/start";
import { daemonSource } from "../projects/store";
import { activeSpace } from "../sidebar/active";
import { keepLeft } from "../sidebar/here";
import { AgentsStep } from "./agents";
import { errorText, type Profile, run, setProfile } from "./api";
import { BrowserStep } from "./browser";
import { IntroCanvas } from "./intro-canvas";
import "./onboarding.css";
import { GitStep } from "./git";
import { NEW_STEPS, type Step, STEPS, TopBar } from "./parts";
import { ProjectsStep } from "./projects";
import { Welcome } from "./welcome";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The first launch [D45, D48, D616]: welcome, name, agents, GitHub or GitLab, projects, each kept in the profile as it is
 * given, so a launch that stops part way picks up where it left off. Finishing the projects marks
 * it done. One shared WebGL background stays mounted across every step, easing from the welcome
 * screen's livelier glow into a calmer one after Continue without restarting.
 */
export function Onboarding({ profile }: { profile: Profile }) {
  const { daemon } = useDaemon();
  // Rust decides it once, before anything is installed here, and keeps it.
  const { developer } = profile;
  const steps = developer ? STEPS : NEW_STEPS;
  const [step, setStep] = useState<Step>(() => (profile.intro_version < profile.intro_current ? "intro" : profile.name ? "agents" : "name"));
  const [reached, setReached] = useState(() => Math.max(steps.indexOf(step), 0));
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [introClock, setIntroClock] = useState<(() => number) | null>(null);
  const [introClipped, setIntroClipped] = useState(false);
  const [introSettled, setIntroSettled] = useState(() => step !== "intro" || reducedMotion());
  const [introLeaving, setIntroLeaving] = useState(false);
  const [canvasUnavailable, setCanvasUnavailable] = useState(false);
  const stopSound = useRef<(() => void) | null>(null);
  // A name that couldn't be saved brings its step back, with the name as typed and why.
  const [nameFailed, setNameFailed] = useState<{ name: string; error: string } | null>(null);
  // Leaving onboarding before the intro sound has ended fades it out.
  useEffect(() => () => stopSound.current?.(), []);
  // The Projects step's lists are read now, so they're there when it opens [D627]; it reads them itself if this fails.
  const online = Boolean(daemon);
  useEffect(() => {
    if (online && !profile.onboarded) run(["projects", "warm"]).catch(() => {});
  }, [daemon, profile.onboarded]);

  const go = (next: Step) => {
    setStep(next);
    setReached((current) => Math.max(current, steps.indexOf(next)));
  };
  /** Marks it done and opens Home, in `project` when one was picked; New chat there stays in it. */
  const finish = (project?: string) => {
    window.location.hash = "";
    // With none too, as an earlier finish that couldn't be saved may have left its own.
    keepLeft(activeSpace(), { project });
    newSession(project ?? null);
    return setProfile(["--done"], {}, { onboarded: true });
  };
  const finishNew = () => {
    setFinishing(true);
    setFinishError(null);
    finish().catch((cause: unknown) => {
      setFinishError(errorText(cause));
      setFinishing(false);
    });
  };
  const onUnavailable = useCallback(() => {
    setCanvasUnavailable(true);
    setIntroSettled(true);
  }, []);
  const onClock = useCallback((next: (() => number) | null) => setIntroClock(() => next), []);

  return (
    <main className="fixed inset-0 flex flex-col">
      <IntroCanvas
        clock={introClock}
        clipped={introClipped}
        settled={introSettled}
        calm={step !== "intro" || introLeaving}
        still={reducedMotion()}
        onUnavailable={onUnavailable}
        className="welcome-canvas size-full"
      />
      <div className="relative flex min-h-0 flex-1 flex-col">
        {step !== "intro" && <TopBar steps={steps} step={step} reached={reached} onStep={go} />}
        {step === "intro" || step === "name" ? (
          <Welcome
            step={step}
            name={nameFailed?.name ?? profile.name}
            nameError={nameFailed?.error ?? null}
            keepMark={!profile.onboarded}
            canvasUnavailable={canvasUnavailable}
            onClock={onClock}
            onClipped={setIntroClipped}
            onSettled={setIntroSettled}
            onLeaving={setIntroLeaving}
            onSound={(stop) => (stopSound.current = stop)}
            onContinue={() => {
              if (!profile.onboarded) go(profile.name ? "agents" : "name");
              setProfile(["--intro"], { intro_version: profile.intro_current }).catch((error: unknown) => console.error(error));
            }}
            onName={(name) => {
              // The agents come in at once; the name is saved meanwhile.
              setNameFailed(null);
              go("agents");
              setProfile(["--name", name], { name }).catch((cause: unknown) => {
                setNameFailed({ name, error: errorText(cause) });
                go("name");
              });
            }}
          />
        ) : step === "agents" ? (
          <AgentsStep
            plain={!developer}
            finishing={finishing}
            finishError={finishError}
            onBack={() => go("name")}
            onContinue={() => (developer ? go("browser") : finishNew())}
          />
        ) : step === "browser" ? (
          <BrowserStep onBack={() => go("agents")} onContinue={() => go("git")} />
        ) : step === "git" ? (
          <GitStep onBack={() => go("browser")} onContinue={() => go("projects")} />
        ) : (
          <ProjectsStep source={daemonSource} offline={!daemon} onBack={() => go("git")} onContinue={finish} />
        )}
      </div>
    </main>
  );
}
