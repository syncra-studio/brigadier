import { spawnSync } from "node:child_process"

// Brigadier's guard [D28, D922, D929]: the last plugin, so it sees what any plugin before it
// rewrote, on the tool's input and on the shell command itself.
const SKILL =
  "Not here: in Brigadier the user's desktop apps are `brigadier computer`; `brigadier help computer` says how."

// Brigadier's own check of a shell command, the one every agent runs [D175, D929]: its refusal, if
// any, else its hint naming the `brigadier` command that covers it (archived-bench D39). It alone
// reads one, so a brief that only names what it refuses passes, as on every agent.
const BRIGADIER = __BRIGADIER__
const check = (command, tool = "", input = {}, cwd) => {
  const r = spawnSync(BRIGADIER, ["hook", "drive"], { input: JSON.stringify({ tool_name: tool, tool_input: { ...input, command }, cwd }) })
  if (r.status === 0) {
    try { return { hint: JSON.parse(String(r.stdout)).hookSpecificOutput.additionalContext } } catch { return {} }
  }
  // Not checked (Brigadier missing or killed) is refused too, so the guard never silently lapses.
  return { why: r.status === 2 ? String(r.stderr).trim() : `Refused: Brigadier's guard couldn't check this command (${r.error ?? `exit ${r.status ?? r.signal}`}).` }
}
// Text the shell prints to stderr, encoded, so the level's own deny rules, which see this command
// next, don't refuse it and lose its words.
const say = (text) => `echo ${Buffer.from(text + "\n").toString("base64")} | base64 -d >&2`

export default {
  id: "brigadier.guard",
  setup: async (ctx) => {
    await ctx.tool.hook("execute.before", (e) => {
      if (e.tool === "skill" && /computer-use/.test(String(e.input?.id))) throw new Error(SKILL)
      const why = typeof e.input?.command === "string" && check(e.input.command).why
      if (why) throw new Error(why)
      // An MCP tool (`<server>_<tool>`) that boots, opens or ends a device outside Brigadier.
      const device = /sim|emulator|avd/i.test(e.tool) && check("", e.tool).why
      if (device) throw new Error(device)
      // A file a worker's tool changes in a worktree not its own: an MCP server's tool too.
      const file = /edit|write|patch|replace|create|delete|move/i.test(e.tool) && check("", e.tool, e.input).why
      if (file) throw new Error(file)
    })
    await ctx.shell.hook("create.before", (e) => {
      // Where it runs: its `workdir`, else the session's folder.
      const { why, hint } = check(e.command, "", {}, e.cwd)
      if (why) e.command = `${say(why)}; exit 2`
      // After the command, so the level's rules still match its start, and with its exit status.
      else if (hint) e.command = `${e.command}\n__b=$?; ${say(hint)}; (exit $__b)`
    })
  },
}
