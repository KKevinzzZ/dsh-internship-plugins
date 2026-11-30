import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { omissionNotice, RECALL_TOOL_NAME } from './tool-output-compaction.mjs'

export const name = 'internship-tool-output-recall'
export const inject = ['sessionQuery', 'tokenMeter', 'tools']

const TOKEN_LIMIT = 512
const LINE_LIMIT = 8
const EXCERPT_LIMIT = 512

function originalOutput(events, callId) {
  const marker = omissionNotice(callId)
  for (const event of events) {
    if (event.type !== 'tool/result' || event.surfaceOp?.op !== 'replace') continue
    if (event.data.message.source.callId !== callId) continue
    const { startSeq, endSeq } = event.surfaceOp
    const original = events[startSeq]
    if (startSeq !== endSeq || original?.type !== 'tool/result' || original.surfaceOp !== 'append'
      || original.data.message.source.callId !== callId || !event.sourceEventSeqs?.includes(startSeq)) continue
    const prune = events[event.seq - 1]
    if (prune?.type === 'compaction/prune' && prune.data.shadowedSeqs.includes(startSeq)
      && event.data.message.content.some(block => block.type === 'text' && block.text.includes(marker))) {
      return original.data.message
    }
  }
  return null
}

function excerpt(line, offset) {
  const points = Array.from(line)
  if (points.length <= EXCERPT_LIMIT) return line
  const position = Array.from(line.slice(0, offset)).length
  const start = Math.max(0, position - 128)
  const end = start + EXCERPT_LIMIT
  return `${start > 0 ? '…' : ''}${points.slice(start, end).join('')}${end < points.length ? '…' : ''}`
}

function readPage(original, keyword, startLine, meter, signal) {
  const lines = original.content.filter(block => block.type === 'text')
    .map(block => block.text).join('\n').split(/\r\n|\r|\n/u)
  const selected = []
  let nextLine
  const format = (entries, more) => entries.join('\n') + (more === undefined ? '' : `\n[More: use startLine=${more}]`)
  for (let index = startLine - 1; index < lines.length; index++) {
    signal.throwIfAborted()
    const line = lines[index]
    const offset = keyword === undefined ? 0 : line.indexOf(keyword)
    if (offset === -1) continue
    const number = index + 1
    const row = `${number}: ${excerpt(line, offset)}`
    const candidate = format([...selected, row], number + 1)
    const priced = { ...original, content: [{ type: 'text', text: candidate }] }
    if (selected.length >= LINE_LIMIT || meter.estimateMessage(priced) > TOKEN_LIMIT) {
      nextLine = number
      break
    }
    selected.push(row)
  }
  return selected.length === 0 ? 'No matching lines in the saved tool output.' : format(selected, nextLine)
}

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: RECALL_TOOL_NAME,
    description: 'Read selected original lines from a B2-truncated tool result in this conversation. Use the callId in the omission notice and a literal keyword identifying the missing detail (preferred) or a one-based line number. Use the returned startLine for the next page. Avoid broad reads.',
    parameters: {
      callId: { type: 'string', required: true, description: 'The exact callId from the B2 omission notice.' },
      keyword: { type: 'string', description: 'Optional case-sensitive literal from the requested line, up to 128 Unicode code points.' },
      startLine: { type: 'integer', description: 'One-based line to start at. Defaults to 1.' },
    },
    output: { schema: { type: 'string' }, render: (_args, content) => [{ type: 'text', text: content }] },
    async execute({ callId, keyword, startLine = 1 }, exec) {
      if (!callId || Array.from(callId).length > 256 || (keyword !== undefined && (Array.from(keyword).length > 128 || keyword.length === 0))
        || !Number.isSafeInteger(startLine) || startLine < 1) {
        throw new ToolArgsError(['Provide a valid callId, optional nonempty keyword, and one-based startLine.'])
      }
      const session = exec.agent?.session
      if (!session) return 'B2 recall requires an active conversation.'
      const observation = await ctx.sessionQuery.observeSession(session.id, { signal: exec.signal, projectionMode: 'none' })
      try {
        const original = originalOutput(observation.events, callId)
        return original ? readPage(original, keyword, startLine, ctx.tokenMeter, exec.signal)
          : 'No B2-truncated tool result with this callId exists in the current conversation.'
      } finally {
        observation[Symbol.dispose]()
      }
    },
  }))
}
