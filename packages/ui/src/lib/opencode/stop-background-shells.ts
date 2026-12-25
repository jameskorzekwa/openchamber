import type { OpenCodeClient } from "@opencode/client"
import { shellCancellationNote, type ShellToStop } from "./background-shell"

export type StopBackgroundShellsParams = {
  sessionID: string
  sessionDirectory?: string | null
  shells: readonly [ShellToStop, ...ShellToStop[]]
}

export type ShellStopHost = {
  clientFor: (directory?: string | null) => OpenCodeClient
  call: <T>(operation: string, run: () => Promise<T>) => Promise<T>
  callUnlessGone: <T>(operation: string, goneTags: readonly string[], run: () => Promise<T>) => Promise<T | null>
  ownsRuntime: () => boolean
}

type ShellsGoneListener = (shellIDs: readonly string[]) => void

const shellsGoneListeners = new Set<ShellsGoneListener>()

export const onShellsGoneFromOpencode = (listener: ShellsGoneListener): (() => void) => {
  shellsGoneListeners.add(listener)
  return () => {
    shellsGoneListeners.delete(listener)
  }
}

export async function stopBackgroundShells(host: ShellStopHost, params: StopBackgroundShellsParams): Promise<void> {
  const note = shellCancellationNote(params.shells)
  // external: https://github.com/anomalyco/opencode/blob/v2.4.1/packages/protocol/src/groups/job.ts job.cancel (2.4.0) reports an agent's command as cancelled; a command the user ran is no job, and a server without job.list (before 2.3) or job.cancel (before 2.4) gets its shells removed.
  const jobs = await host.clientFor(params.sessionDirectory).experimental.job.list({ status: "running" })
    .then((running) => new Set(running.map((job) => job.id)), () => new Set<string>())
  const ensureRuntime = () => { if (!host.ownsRuntime()) throw new Error("Commands were not stopped because the runtime changed.") }
  ensureRuntime()
  await host.call("session.synthetic", () =>
    host.clientFor(params.sessionDirectory).session.synthetic({
      sessionID: params.sessionID,
      text: note.text,
      description: note.description,
      metadata: note.metadata,
      resume: false,
    }),
  )
  ensureRuntime()
  const gone: string[] = []
  const listed = new Map<string, Promise<ReadonlySet<string> | null>>()
  // external: https://github.com/anomalyco/opencode/blob/v2.6.7/packages/protocol/src/groups/shell.ts shell.remove answers 204 for a command OpenCode no longer has and sends no shell.exited for it, and 404 LocationNotFoundError when its folder was removed; only the folder's list tells whether a command still runs.
  const runningIn = (directory: string) => {
    const known = listed.get(directory)
    if (known) return known
    const read = host.callUnlessGone("shell.list", ["LocationNotFoundError"], () => host.clientFor(directory).shell.list())
      .then((response) => new Set((response?.data ?? []).flatMap((info) => (info.status === "running" ? [String(info.id)] : []))), () => null)
    listed.set(directory, read)
    return read
  }
  const remove = async (shell: ShellToStop) => {
    ensureRuntime()
    const removed = await host.callUnlessGone("shell.remove", ["LocationNotFoundError", "ShellNotFoundError"], () =>
      host.clientFor(shell.shellDirectory).shell.remove({ id: shell.shellID }).then(() => true))
    if (!removed) gone.push(shell.shellID)
  }
  const stop = async (shell: ShellToStop) => {
    ensureRuntime()
    const running = await runningIn(shell.shellDirectory)
    if (running && !running.has(shell.shellID)) return void gone.push(shell.shellID)
    ensureRuntime()
    if (!jobs.has(shell.shellID)) return remove(shell)
    return host.clientFor(shell.shellDirectory).experimental.job.cancel({ id: shell.shellID, quiet: true }).then(() => undefined, () => remove(shell))
  }
  const removals = await Promise.allSettled(params.shells.map(stop))
  if (gone.length > 0) shellsGoneListeners.forEach((listener) => listener(gone))
  const failure = removals.find((result) => result.status === "rejected")
  if (failure) throw failure.reason
}
