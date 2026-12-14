// The localStorage the shared logic takes from a browser, set up before any of it loads (index.ts imports it first;
// session/model.ts reads its stars as it loads).
import { AppState } from "react-native";
import { File, Paths } from "expo-file-system";

const g = globalThis as any;
if (!g.localStorage) {
  // One file iOS doesn't purge, for only what shared code keeps (messages on their way, starred models), so they outlive
  // a relaunch [D98]. Its keys are the object's own, as a browser's are, so Object.keys(localStorage) lists them.
  const file = new File(Paths.document, "kv.json");
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let target: object | null = null;
  const flush = (sync: boolean) => {
    if (timer) (clearTimeout(timer), (timer = undefined));
    if (!dirty || !target) return;
    dirty = false;
    try {
      const text = JSON.stringify(target);
      if (sync) file.writeSync(text);
      else void Promise.resolve().then(() => file.write(text)).catch((e) => console.warn("kv:", e));
    } catch (e) {
      console.warn("kv:", e);
    }
  };
  const save = (all: object) => {
    target = all;
    dirty = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => flush(false), 150);
  };
  AppState.addEventListener("change", (state) => state === "background" && flush(true));
  const has = (all: object, k: string) => Object.prototype.hasOwnProperty.call(all, k);
  const methods = {
    getItem(this: Record<string, string>, k: string) { return has(this, k) ? this[k]! : null; },
    setItem(this: Record<string, string>, k: string, v: string) {
      const next = String(v);
      if (has(this, k) && this[k] === next) return;
      this[k] = next;
      save(this);
    },
    removeItem(this: Record<string, string>, k: string) { if (has(this, k)) (delete this[k], save(this)); },
  };
  let saved: Record<string, string> = {};
  try {
    if (file.exists) saved = JSON.parse(file.textSync());
  } catch (e) {
    console.warn("kv:", e);
  }
  g.localStorage = Object.assign(Object.create(methods), saved);
}
