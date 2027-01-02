import { spawnSync } from "node:child_process"
import { homedir } from "node:os"
import { resolve } from "node:path"

// Brigadier's guard [D28, D922, D929]: the last plugin, so it sees what any plugin before it
// rewrote, on the tool's input and on the shell command itself.

// Brigadier's own check of a call, the one every agent runs [D175, D929]: its refusal, if any,
// else its hint naming the `brigadier` command that covers it (archived-bench D39). It alone
// reads one, so a brief that only names what it refuses passes, as on every agent.
const BRIGADIER = __BRIGADIER__
const check = (tool, input, cwd) => {
  const r = spawnSync(BRIGADIER, ["hook", "drive", "opencode"], { input: JSON.stringify({ tool_name: tool, tool_input: input, cwd }) })
  if (r.status === 0) {
    try { return { hint: JSON.parse(String(r.stdout)).hookSpecificOutput.additionalContext } } catch { return {} }
  }
  // Not checked (Brigadier missing or killed) is refused too, so the guard never silently lapses.
  return { why: r.status === 2 ? String(r.stderr).trim() : `Refused: Brigadier's guard couldn't check this command (${r.error ?? `exit ${r.status ?? r.signal}`}).` }
}
// A command that only prints `why` to stderr and fails, encoded, so the level's own rules, which
// see it next, don't match its words. Windows' own PowerShell runs it from any shell.
const refusal = (why) => {
  if (process.platform !== "win32") return `echo ${Buffer.from(why + "\n").toString("base64")} | base64 -d >&2; exit 2`
  const text = why.replace(/['‘’‚‛]/g, "$&$&")
  const script = `$ProgressPreference='SilentlyContinue';[Console]::Error.WriteLine('${text}');exit 2`
  return `powershell -NoProfile -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`
}

export default {
  id: "brigadier.guard",
  setup: async (ctx) => {
    // By call id: each one's hint until its result, and the checked commands not started yet.
    const hints = new Map()
    const waiting = new Map()
    // A folder as OpenCode reads it: `~` the home, else from the session's own.
    const folder = (dir) => resolve(ctx.location.directory, String(dir ?? "").replace(/^~(?=$|[\\/])/, () => homedir()))
    const key = (command, cwd) => `${command}\0${cwd}`

    await ctx.tool.hook("execute.before", (e) => {
      const command = typeof e.input?.command === "string" ? e.input.command : ""
      const skill = e.tool === "skill" && /computer-use/.test(String(e.input?.id))
      // An MCP tool (`<server>_<tool>`) that boots, opens or ends a device outside Brigadier; a
      // file a worker's tool changes in a worktree not its own, an MCP server's tool too. A subagent
      // on a model of its own, which a rule of the user's may bar.
      const own = (e.tool === "subagent" || e.tool === "task") && e.input?.model
      if (!command && !skill && !own && !/sim|emulator|avd|edit|write|patch|replace|create|delete|move/i.test(e.tool)) return
      const shell = e.tool === "shell" || e.tool === "bash"
      const cwd = folder(shell ? e.input?.workdir : undefined)
      const { why, hint } = skill ? check("Skill", { skill: "computer-use" }, cwd) : check(e.tool, { ...e.input, command }, cwd)
      if (why) throw new Error(why)
      if (hint) hints.set(e.id, hint)
      if (shell) waiting.set(e.id, key(command, cwd))
    })
    // The hint goes to the model at the end of the call's result. A throw here would crash the turn.
    await ctx.tool.hook("execute.after", (e) => {
      try {
        const hint = hints.get(e.id)
        hints.delete(e.id)
        waiting.delete(e.id)
        if (!hint || e.status !== "completed") return
        const given = e.result.content
        const content = typeof given === "string" ? [{ type: "text", text: given }] : [...(given ?? [])]
        const last = content.findLastIndex((p) => p?.type === "text")
        if (last < 0) content.push({ type: "text", text: hint })
        else content[last] = { ...content[last], text: `${content[last].text}\n\n${hint}` }
        e.result = { ...e.result, content }
      } catch {}
    })
    // Only a command not checked above: one a plugin rewrote since, or the user's own `!`. A throw
    // here would crash the turn, so a refused one is replaced.
    await ctx.shell.hook("create.before", (e) => {
      const cwd = folder(e.cwd)
      const calls = [...waiting.keys()]
      const same = calls.find((id) => waiting.get(id) === key(e.command, cwd))
      if (same) return void waiting.delete(same)
      // The event names no call: only with one waiting is a rewritten command surely that one's,
      // and so its hint, in place of the one for the command it replaced.
      const id = calls.length === 1 ? calls[0] : undefined
      waiting.delete(id)
      const { why, hint } = check("shell", { command: e.command }, cwd)
      if (why) e.command = refusal(why)
      if (id && hint) hints.set(id, hint)
      else hints.delete(id)
    })
  },
}
