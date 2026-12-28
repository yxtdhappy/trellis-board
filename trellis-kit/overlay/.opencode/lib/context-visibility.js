/**
 * Return the first ordinary user-authored text part.
 *
 * Trellis plugins can run in either order, so callers must not mistake a
 * synthetic context part inserted by another plugin for the user's prompt.
 */
export function findUserTextPart(parts) {
  if (!Array.isArray(parts)) return undefined
  return parts.find(
    part => part?.type === "text" && part.synthetic !== true && part.text !== undefined,
  )
}

/**
 * Index of the last user message in an OpenCode V2 `{role, content}[]` or
 * V1 `{info, parts}[]` transcript.
 */
function messageRole(message) {
  return message?.role ?? message?.info?.role
}

function messageParts(message) {
  if (Array.isArray(message?.content)) return message.content
  if (Array.isArray(message?.parts)) return message.parts
  return []
}

export function findLatestUserMessageIndex(messages) {
  if (!Array.isArray(messages)) return -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messageRole(messages[i]) === "user") return i
  }
  return -1
}

export function latestUserPromptText(messages) {
  const index = findLatestUserMessageIndex(messages)
  if (index < 0) return ""
  const part = findUserTextPart(messageParts(messages[index]))
  return typeof part?.text === "string" ? part.text : ""
}

export function transcriptHasAssistantMessage(messages) {
  if (!Array.isArray(messages)) return false
  return messages.some(message => messageRole(message) === "assistant")
}

/**
 * Clone the latest user message and prepend an ephemeral text block.
 * Supports OpenCode V2 `{ role, content }` messages and falls back to V1
 * `{ info, parts }` messages. The original message object and its array are
 * left untouched so a transform cannot leak into OpenCode's stored history.
 */
export function prependEphemeralText(messages, text) {
  if (!Array.isArray(messages)) return false
  if (typeof text !== "string") return false
  const index = findLatestUserMessageIndex(messages)
  if (index < 0) return false
  const original = messages[index]
  if (Array.isArray(original.content)) {
    const content = original.content.slice()
    content.unshift({
      type: "text",
      text,
    })
    messages[index] = {
      ...original,
      content,
    }
    return true
  }
  const parts = Array.isArray(original.parts) ? original.parts.slice() : []
  parts.unshift({
    type: "text",
    text,
    synthetic: true,
  })
  messages[index] = {
    ...original,
    parts,
  }
  return true
}
