import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, omissionNotice, truncateToolOutput } from '../plugin/tool-output-compaction.mjs'

const text = value => Object.freeze({ type: 'text', text: value })
const payload = (...content) => Object.freeze({ content: Object.freeze(content), isError: false, source: { callId: 'call-1' } })
const omitted = omissionNotice('call-1')
const oversized = 'a'.repeat(4096) + 'b'.repeat(3073) + 'c'.repeat(1024)

test('uses a strict 8192-code-point threshold and preserves Unicode boundaries', () => {
  assert.equal(truncateToolOutput(payload(text('😀'.repeat(8192)))), null)
  const head = '😀'.repeat(4096)
  const tail = '🍎'.repeat(1024)
  const original = payload(text(head + '中'.repeat(3073) + tail))
  const cut = truncateToolOutput(original)
  assert.deepEqual(cut.content, [text(head + omitted + tail)])
  assert.equal(cut.charsBefore, 8193)
  assert.equal(cut.charsAfter, Array.from(cut.content[0].text).length)
  assert.equal(truncateToolOutput(payload(...cut.content)), null)
})

test('counts all text blocks together, preserving retained block order and metadata', () => {
  const first = text('x'.repeat(4096))
  const last = Object.freeze({ ...text('z'.repeat(1024)), signature: 'tail-metadata' })
  const original = payload(first, text('y'.repeat(2000)), text('Y'.repeat(1073)), last)
  assert.deepEqual(truncateToolOutput(original).content, [first, text(omitted), last])
  assert.equal(original.content.length, 4)
})

test('truncates over-budget text while preserving image blocks and error status', () => {
  const image = Object.freeze({ type: 'image', attachment: { attachmentId: 'image-1' } })
  const original = { ...payload(text('a'.repeat(4096)), image, text('b'.repeat(3073) + 'c'.repeat(1024))), isError: true }
  const cut = truncateToolOutput(original)
  assert.deepEqual(cut.content, [text('a'.repeat(4096)), image, text(omitted + 'c'.repeat(1024))])
  assert.equal(original.isError, true)
  assert.equal(truncateToolOutput(payload()), null)
})

function fixture(t) {
  const log = t.mock.method(console, 'log', () => {})
  const events = [
    { seq: 0, type: 'tool/result', surfaceOp: 'append', data: {
      turn: 1, step: 1, message: { ...payload(text(oversized)), id: 'old' },
    } },
    { seq: 1, type: 'step/start', data: { turn: 2, step: 1 } },
    { seq: 2, type: 'tool/result', surfaceOp: 'append', data: {
      turn: 2, step: 1, isError: true, message: { ...payload(text(oversized)), id: 'new', role: 'tool', isError: true },
    } },
    { seq: 3, type: 'step/end', data: { turn: 2, step: 1 } },
  ]
  const batch = []
  const session = {
    id: 'test-session',
    get seq() { return events.length },
    surface: { nodes: [0, 2] },
    deriveEventMessage: event => event.data.message,
    append(inputs) {
      batch.push(inputs)
      for (const [type, data, options] of inputs) {
        const seq = events.length
        events.push({ seq, type, data, ...options })
        if (options) {
          const index = this.surface.nodes.indexOf(options.surfaceOp.startSeq)
          this.surface.nodes[index] = seq
        }
      }
    },
  }
  const dispose = t.mock.fn()
  const observeSession = t.mock.fn(async () => ({ events, cursor: session.seq - 1, [Symbol.dispose]: dispose }))
  let listener
  apply({
    effect: start => start(),
    on(event, fn, options) {
      assert.equal(event, 'agent/pre-step')
      assert.deepEqual(options, { prepend: true })
      listener = fn
    },
    sessionQuery: { observeSession },
    tokenMeter: { estimateMessage: () => 1024 },
  })
  const run = (step, next = () => 'next', signal = new AbortController().signal) => listener({
    agent: { session }, turn: 2, step, signal,
  }, next)
  return { run, batch, events, session, log, observeSession, dispose }
}

test('commits only the fresh result before its first model step', async t => {
  const { run, batch, events, dispose, log, session } = fixture(t)
  assert.equal(await run(2, () => batch.length), 1)
  const [prune, replacement] = batch[0]
  assert.deepEqual(prune, ['compaction/prune', {
    shadowedRange: { start: 2, end: 2 }, shadowedSeqs: [2], shadowedTokenCount: 1024,
  }])
  const freshMessage = events[2].data.message
  assert.deepEqual(replacement, ['tool/result', {
    ...events[2].data, message: { ...freshMessage, content: [text('a'.repeat(4096) + omitted + 'c'.repeat(1024))] },
  }, { surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 }, sourceEventSeqs: [2] }])
  assert.equal(session.surface.nodes[0], 0)
  assert.equal(freshMessage.content[0].text, oversized)
  assert.equal(await run(2, () => batch.length), 1)
  assert.equal(dispose.mock.callCount(), 2)
  assert.equal(log.mock.callCount(), 1)
})

test('skips the first step and a cancelled turn', async t => {
  const { run, observeSession } = fixture(t)
  assert.equal(await run(1), 'next')
  assert.equal(await run(2, undefined, AbortSignal.abort()), 'next')
  assert.equal(observeSession.mock.callCount(), 0)
})
