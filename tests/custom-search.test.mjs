import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

// Resolve the host-provided peer from the same sibling checkout used to run DSH.
const dshTools = new URL('../../deepseek-harness/packages/core/tools/lib/index.js', import.meta.url)
const peerHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === '@deepseek-ai/dsh-tools' ? dshTools.href : specifier, context)
  },
})
let apply
try {
  apply = (await import('../plugin/index.js')).apply
} finally {
  peerHook.deregister()
}

function fixture(t, respond) {
  const savedKey = process.env.DEEPSEEK_API_KEY
  process.env.DEEPSEEK_API_KEY = 'offline-test-key'
  t.after(() => {
    if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = savedKey
  })
  const fetch = t.mock.method(globalThis, 'fetch', respond)
  const register = t.mock.fn()
  apply({ tools: { register } })
  assert.equal(register.mock.callCount(), 1)
  const [tool] = register.mock.calls[0].arguments
  assert.equal(tool.name, 'custom_search_tool')
  assert.equal(tool.timeoutMs, 30_000)
  return {
    fetch,
    search(query, signal = new AbortController().signal) {
      return tool.execute({ query }, { signal })
    },
  }
}

test('sends one authenticated search and returns the first three ranked sources', async t => {
  const urls = ['https://example.org/b', 'https://example.org/a', 'https://example.org/d']
  const { search, fetch } = fixture(t, () => Response.json({ results: [
    { title: ' First ', url: urls[0], summary: ' Long summary ', snippet: 'Short', content: 'Unused' },
    { url: urls[1], snippet: ' Fallback ' },
    { title: 'Third', url: urls[2] },
    { title: 'Fourth', url: 'https://example.org/c' },
  ] }))
  const { signal } = new AbortController()
  const result = await search('  最新模型  ', signal)
  assert.equal(fetch.mock.callCount(), 1)
  const [url, request] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://api.deepseek.com/v1/tools/search')
  assert.equal(request.method, 'POST')
  assert.deepEqual(request.headers, { Authorization: 'Bearer offline-test-key', 'Content-Type': 'application/json' })
  assert.deepEqual(JSON.parse(request.body), { query: '最新模型', count: 3, need_content: false })
  assert.equal(request.signal, signal)
  assert.deepEqual(result, { results: [
    { title: 'First', url: urls[0], summary: 'Long summary' },
    { title: urls[1], url: urls[1], summary: 'Fallback' },
    { title: 'Third', url: urls[2], summary: '' },
  ] })
})

test('validates trimmed Unicode code points before fetching and accepts an empty result', async t => {
  const { search, fetch } = fixture(t, () => Response.json({ results: [] }))
  await assert.rejects(search('  '), /1–128 Unicode/)
  await assert.rejects(search('🌐'.repeat(129)), /1–128 Unicode/)
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(await search('🌐'.repeat(128)), { results: [] })
  assert.equal(fetch.mock.callCount(), 1)
})

test('requires a key before sending the request', async t => {
  const { search, fetch } = fixture(t, () => Response.json({ results: [] }))
  delete process.env.DEEPSEEK_API_KEY
  await assert.rejects(search('query'), /Set DEEPSEEK_API_KEY/)
  assert.equal(fetch.mock.callCount(), 0)
})

for (const [scenario, respond, expected] of [
  ['HTTP error', () => new Response('private body', { status: 429 }), /^DeepSeek Search returned HTTP 429\.$/],
  ['network failure', () => { throw new TypeError('network error') }, /Check the network connection/],
  ['invalid JSON', () => new Response('{'), /invalid JSON/],
  ['missing results', () => Response.json({}), /missing a results array/],
  ['missing URL', () => Response.json({ results: [{ title: 'No link' }] }), /without a URL/],
]) {
  test(`returns a tool error after one request on ${scenario}`, async t => {
    const { search, fetch } = fixture(t, respond)
    await assert.rejects(search('query'), { message: expected })
    assert.equal(fetch.mock.callCount(), 1)
  })
}

test('propagates cancellation before and during the request', async t => {
  const { search, fetch } = fixture(t, (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const reason = new Error('cancelled by caller')
  await assert.rejects(search('query', AbortSignal.abort(reason)), error => error === reason)
  assert.equal(fetch.mock.callCount(), 0)
  const controller = new AbortController()
  const pending = search('query', controller.signal)
  assert.equal(fetch.mock.callCount(), 1)
  controller.abort(reason)
  await assert.rejects(pending, error => error === reason)
})
