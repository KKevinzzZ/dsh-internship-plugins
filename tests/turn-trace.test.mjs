import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../plugin/turn-trace.mjs'

function fixture(t) {
  const hooks = new Map()
  apply({ on: (name, listener) => hooks.set(name, listener) })
  const lines = []
  const prefix = '[turn-trace] '
  t.mock.method(console, 'log', line => {
    assert.ok(line.startsWith(prefix))
    lines.push(JSON.parse(line.slice(prefix.length)))
  })
  function session(id, turn) {
    const agent = { session: { id } }
    return {
      emit(type, seq, data = {}) {
        hooks.get('session/event')(agent.session, { type, seq, data: { turn, ...data } })
      },
      dispatch(event, data) {
        hooks.get('internal/dispatch')('serial', event, [{ agent, turn, ...data }])
      },
      dispose() { hooks.get('session/disposed')(agent.session) },
    }
  }
  return { lines, session }
}

test('prints the complete two-step search turn in order with correlated metadata', t => {
  const { lines, session } = fixture(t)
  const s = session('search', 1)
  const tool = 'custom_search_tool'
  const callId = 'search-1'
  s.emit('turn/start', 4)
  s.dispatch('agent/pre-step', { step: 1 })
  s.emit('step/start', 6, { step: 1 })
  s.emit('tool/call', 20, { step: 1, callId, name: tool })
  s.dispatch('tools/execute', { callId, name: tool })
  s.emit('tool/result', 21, { step: 1, message: { toolCallId: callId, isError: false } })
  s.dispatch('agent/pre-step', { step: 2 })
  s.emit('step/start', 23, { step: 2 })
  s.emit('turn/end', 27, { reason: { kind: 'completed' } })
  s.dispatch('agent/pre-step', { step: 3 })
  assert.deepEqual(lines, [
    { event: 'turn/start', seq: 4 },
    { event: 'agent/pre-step', step: 1 },
    { event: 'step/start', seq: 6, step: 1 },
    { event: 'tool/call', seq: 20, step: 1, callId, tool },
    { event: 'tools/execute', step: 1, callId, tool },
    { event: 'tool/result', seq: 21, step: 1, callId, tool, isError: false },
    { event: 'agent/pre-step', step: 2 },
    { event: 'step/start', seq: 23, step: 2 },
    { event: 'turn/end', seq: 27, reason: 'completed' },
  ].map(row => ({ sessionId: 'search', turn: 1, ...row })))
})

test('isolates interleaved sessions even when they reuse the same call ID', t => {
  const { lines, session } = fixture(t)
  const a = session('a', 1)
  const b = session('b', 3)
  const callId = 'shared'
  a.emit('turn/start', 1)
  b.emit('turn/start', 10)
  a.emit('tool/call', 2, { callId, name: 'alpha', step: 1 })
  b.emit('tool/call', 11, { callId, name: 'beta', step: 2 })
  b.dispatch('tools/execute', { callId, name: 'beta' })
  // The first session's tool was blocked before execution.
  a.emit('tool/result', 3, { step: 1, message: { toolCallId: callId, isError: true } })
  a.dispose()
  a.dispatch('agent/pre-step', { step: 2 })
  a.emit('step/start', 4, { step: 2 })
  b.emit('tool/result', 12, { step: 2, message: { toolCallId: callId, isError: false } })
  assert.deepEqual(lines.filter(row => row.sessionId === 'a').map(row => row.event),
    ['turn/start', 'tool/call', 'tool/result'])
  assert.deepEqual(lines.filter(row => row.event === 'tools/execute'), [
    { event: 'tools/execute', sessionId: 'b', turn: 3, step: 2, callId, tool: 'beta' },
  ])
  assert.deepEqual(lines.filter(row => row.event === 'tool/result'), [
    { event: 'tool/result', sessionId: 'a', turn: 1, step: 1, seq: 3, callId, tool: 'alpha', isError: true },
    { event: 'tool/result', sessionId: 'b', turn: 3, step: 2, seq: 12, callId, tool: 'beta', isError: false },
  ])
})
