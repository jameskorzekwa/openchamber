import type { Message } from "@/lib/opencode/model"

export const findMessageIndex = (messages: readonly Message[], messageID: string): number => (
  messages.findIndex((message) => message.id === messageID)
)

export const isSameCompletedCompaction = (a: Message, b: Message): boolean => {
  if (a.role !== "compaction" || b.role !== "compaction" || a.status !== "completed" || b.status !== "completed") return false
  const settlement = ({ reason, summary, model, cost, tokens }: typeof a) => JSON.stringify([
    reason, summary, model?.providerID, model?.id, model?.variant, cost,
    tokens?.input, tokens?.output, tokens?.reasoning, tokens?.cache.read, tokens?.cache.write,
  ])
  return settlement(a) === settlement(b)
}

/**
 * True when `message` is older than every loaded message, by both id and
 * creation time: it belongs to history before the loaded window.
 */
export const isBeforeLoadedWindow = (messages: readonly Message[], message: Message): boolean => {
  if (messages.length === 0) return false
  for (const loaded of messages) {
    if (message.id >= loaded.id || message.time.created >= loaded.time.created) return false
  }
  return true
}

/**
 * Inserts a message that arrived by event. Messages normally append in arrival
 * order. A message older than the whole loaded window is not appended after
 * newer turns: with `outsideWindow: "drop"` it is left out (returns -1), so
 * the history reader supplies it in its place; otherwise it goes first.
 */
export const insertMessageInEventOrder = <T extends Message>(
  messages: T[],
  message: T,
  options: { outsideWindow?: "drop" | "first" } = {},
): number => {
  if (options.outsideWindow && isBeforeLoadedWindow(messages, message)) {
    if (options.outsideWindow === "drop") return -1
    messages.unshift(message)
    return 0
  }
  let prompt = -1
  if (message.role === "synthetic" && !message.pending) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role !== "user" || messages[i].time.created !== message.time.created) continue
      prompt = i
      break
    }
  }
  const index = prompt < 0 ? messages.length : prompt
  messages.splice(index, 0, message)
  return index
}

export const messagesBefore = <T extends Message>(messages: readonly T[], messageID?: string): T[] => {
  if (!messageID) return messages as T[]
  const index = findMessageIndex(messages, messageID)
  return index < 0 ? messages as T[] : messages.slice(0, index)
}

export const messagesFrom = <T extends Message>(messages: readonly T[], messageID?: string): T[] => {
  if (!messageID) return []
  const index = findMessageIndex(messages, messageID)
  return index < 0 ? [] : messages.slice(index)
}
