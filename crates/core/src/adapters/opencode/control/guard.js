import { spawnSync } from "node:child_process"

// Brigadier's guard [D28, D922, D929]: the last plugin, so it sees what any plugin before it
// rewrote, on the tool's input and on the shell command itself.
const SKILL =
  "Not here: in Brigadier the user's Mac apps are `brigadier computer`; `brigadier help computer` says how."

// Brigadier's own check of a shell command, the one every agent runs [D175, D929]: its refusal, if
// any. It alone reads one, so a brief that only names what it refuses passes, as on every agent.
const BRIGADIER = __BRIGADIER__
const refused = (command) => {
  const r = spawnSync(BRIGADIER, ["hook", "drive"], { input: JSON.stringify({ tool_input: { command } }) })
  if (r.status === 0) return null
  // Not checked (Brigadier missing or killed) is refused too, so the guard never silently lapses.
  return r.status === 2 ? String(r.stderr).trim() : `Refused: Brigadier's guard couldn't check this command (${r.error ?? `exit ${r.status ?? r.signal}`}).`
}

export default {
  id: "brigadier.guard",
  setup: async (ctx) => {
    await ctx.tool.hook("execute.before", (e) => {
      if (e.tool === "skill" && /computer-use/.test(String(e.input?.id))) throw new Error(SKILL)
      const why = typeof e.input?.command === "string" && refused(e.input.command)
      if (why) throw new Error(why)
    })
    await ctx.shell.hook("create.before", (e) => {
      // Encoded, so the level's own deny rules, which see this command next, don't refuse the
      // refusal and lose its words.
      const why = refused(e.command)
      if (why) e.command = `echo ${Buffer.from(why + "\n").toString("base64")} | base64 -d >&2; exit 2`
    })
  },
}
