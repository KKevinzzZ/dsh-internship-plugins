export const name = 'internship-tool-output-compaction'
export const inject = ['sessionQuery', 'tokenMeter']

const TEXT_LIMIT = 8192
const HEAD_LENGTH = 4096
const TAIL_LENGTH = 1024
export const RECALL_TOOL_NAME = 'b2_read_tool_output'

export function omissionNotice(callId) {
  return `\n[B2: middle of tool output omitted. Use ${RECALL_TOOL_NAME} with callId=${JSON.stringify(callId)} to read the original.]\n`
}

export function truncateToolOutput(message) {
  const blocks = message.content.map(block => block.type === 'text' ? Array.from(block.text) : null)
  const charsBefore = blocks.reduce((total, block) => total + (block?.length ?? 0), 0)
  if (charsBefore <= TEXT_LIMIT) return null

  const omission = omissionNotice(message.source.callId)
  const content = []
  const tailStart = charsBefore - TAIL_LENGTH
  let offset = 0
  let marked = false
  for (const [index, points] of blocks.entries()) {
    const block = message.content[index]
    if (points === null) {
      content.push(block)
      continue
    }
    const head = points.slice(0, Math.max(0, HEAD_LENGTH - offset))
    const tail = points.slice(Math.max(0, tailStart - offset))
    const crossesCut = offset + points.length > HEAD_LENGTH
    const marker = !marked && crossesCut ? omission : ''
    if (marker) marked = true
    const text = head.join('') + marker + tail.join('')
    if (text) content.push({ ...block, text })
    offset += points.length
  }
  const charsAfter = HEAD_LENGTH + Array.from(omission).length + TAIL_LENGTH
  return charsAfter < charsBefore ? { content, charsBefore, charsAfter } : null
}

function freshResults(session, events, turn, previousStep) {
  const boundary = events.findLastIndex(event => event.type === 'step/start'
    && event.data.turn === turn && event.data.step === previousStep)
  if (boundary === -1) return []

  const nodes = new Set(session.surface.nodes)
  return events.slice(boundary + 1).filter(event => event.type === 'tool/result'
    && event.data.turn === turn && event.data.step === previousStep
    && event.surfaceOp === 'append' && nodes.has(event.seq))
}

export function apply(ctx) {
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())

  ctx.on('agent/pre-step', async ({ agent, turn, step, signal }, next) => {
    const { session } = agent
    if (step <= 1 || signal.aborted) return next()

    const readSignal = AbortSignal.any([signal, lifetime.signal])
    try {
      const observation = await ctx.sessionQuery.observeSession(session.id, { signal: readSignal, projectionMode: 'none' })
      try {
        if (!readSignal.aborted) {
          const results = freshResults(session, observation.events, turn, step - 1)
          const replacements = []
          const inputs = []
          for (const event of results) {
            const message = session.deriveEventMessage(event)
            const cut = truncateToolOutput(message)
            if (!cut) continue

            const { seq } = event
            inputs.push(['compaction/prune', {
              shadowedRange: { start: seq, end: seq },
              shadowedSeqs: [seq],
              shadowedTokenCount: ctx.tokenMeter.estimateMessage(message),
            }], ['tool/result', {
              ...event.data,
              message: { ...event.data.message, content: cut.content },
            }, {
              surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
              sourceEventSeqs: [seq],
            }])
            replacements.push({
              originalSeq: seq, callId: message.source.callId, charsBefore: cut.charsBefore, charsAfter: cut.charsAfter,
            })
          }
          if (inputs.length > 0) {
            session.append(inputs)
            for (const replacement of replacements) {
              console.log(`[b2-compaction] ${JSON.stringify({ sessionId: session.id, turn, step, ...replacement })}`)
            }
          }
        }
      } finally {
        observation[Symbol.dispose]()
      }
    } catch (error) {
      if (!readSignal.aborted) {
        console.warn(`[b2-compaction] ${JSON.stringify({ sessionId: session.id, turn, step, error: error.name })}`)
      }
    }
    return next()
  }, { prepend: true })
}
