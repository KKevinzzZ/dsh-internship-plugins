import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { apply } from '../plugin/deep-research.mjs'
import { aggregateEvidence, checkEvidence, fetchedPage, sourceUrl, pageExcerpt } from '../plugin/research-evidence.mjs'

const headings = ['Runtime', 'Modules', 'Upgrade']
const quote = 'This official release introduced a verifiable change.'
const question = 'Compare releases'
const model = { provider: 'fixture', model: 'research' }
const verdict = (id, label = 'Approve research') => ({ answers: [{ id, selected: [label] }] })

function fixture(t, table = new Map(), options = {}) {
  const entries = new Map()
  const hooks = new Map()
  const asks = []
  const children = []
  const inputs = []
  const logs = t.mock.method(console, 'log', () => {})
  const agent = { id: 'root', model: { current: () => model } }
  let guard
  let teardown
  const ctx = {
    effect(register) { teardown = register() },
    on(event, handler) { hooks.set(event, handler) },
    storageDomain: { open: async () => ({ table: () => ({ get: key => table.get(key), put: async (key, value) => table.set(key, value) }), close: async () => {} }) },
    commands: { register: entry => entries.set(entry.name, entry.handler) },
    userQuestions: { ask({ questions, signal }) {
      return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        asks.push({ question: questions[0], answer(label) {
          signal.removeEventListener('abort', abort)
          resolve(verdict(questions[0].id, label))
        } })
      })
    } },
    tools: { get: () => ({}), guard: fn => { guard = fn } },
    web: { fetchReady: async () => true },
    sessionQuery: { observeSession: async () => ({
      projections: { values: { tokenUsage: { uncachedInputTokens: 4, outputTokens: 3 } } }, [Symbol.dispose]() {},
    }) },
    llm: { async *stream(request) {
      const data = JSON.parse(request.messages[0].content[0].text)
      inputs.push({ ...request, data })
      let text
      if (request.system.startsWith('You plan')) text = JSON.stringify({ headings: data.feedback ? ['Runtime revised', ...headings.slice(1)] : headings })
      else if (request.system.startsWith('Check whether')) text = JSON.stringify({ issues: options.alwaysReject ? [{ kind: 'wording', heading: 'Modules', statement: 'Version', sourceIds: [], detail: '核对版本' }] : [] })
      else text = '# Report\n\n' + data.summaries.map(({ heading, evidence = [] }) =>
        `## ${heading}\n\n${evidence.length ? `Summary ${data.issues ? `[${evidence[0].id}]` : ''}` : '资料不足'}`).join('\n\n')
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'usage', usage: { inputTokens: 80, outputTokens: 10 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } },
    subagents: { async startActivation(spec) {
      const request = JSON.parse(spec.prompt[0].text.split('\n').at(-1))
      const child = { id: spec.childId, ctx: { tools: { register() {}, restrict: filter => { spec.filter = filter } } } }
      const completion = Promise.withResolvers()
      const activation = { spec, child, request, disposed: 0, result: completion.promise,
        async dispose() { this.disposed += 1; completion.resolve({ stopReason: 'aborted' }) },
      }
      children.push(activation)
      hooks.get('agent/created')({ agent: child })
      if (options.park) return activation
      await options.childGate
      if (options.burst) {
        for (const name of ['custom_search_tool', 'web_fetch']) {
          await Promise.all(Array.from({ length: 12 }, async (_, i) => {
            const exec = { callId: child.id + '/' + name + '/' + i, agent: child, name, arguments: {} }
            const result = await hooks.get('tools/execute')(exec, async () => {
              options.burst[name]++
              return { isError: false, value: {} }
            })
            if (!result.isError) hooks.get('tools/result')(exec, result)
          }))
        }
        completion.resolve({ stopReason: 'completed', structured: { summary: '', evidence: [] } })
        return activation
      }
      const perform = async (name, args, value) => {
        const exec = { callId: `${child.id}/${name}`, agent: child, name, arguments: args }
        assert.equal(guard(exec), undefined)
        await hooks.get('tools/execute')(exec, async () => {})
        hooks.get('tools/result')(exec, { isError: false, value })
      }
      assert.match(guard({ agent: child, name: 'pwsh' }), /can only search/)
      const url = `https://example.org/${encodeURIComponent(request.heading)}`
      await perform('custom_search_tool', { query: request.heading }, { results: [{ url }] })
      await perform('web_fetch', { url }, { url, statusCode: 200, body: { kind: 'text', content: quote } })
      completion.resolve(options.missing === request.heading ? { stopReason: 'error' } : {
        stopReason: 'completed', structured: { summary: 'Verified summary', evidence: [{ url, title: request.heading, quote }] },
      })
      return activation
    } },
  }
  return {
    table, asks, children, inputs, logs, start: () => apply(ctx, options.config, { recallTool: () => ({}), pageContent: r => r.content }), stop: () => teardown(),
    run: (name, rawInput = '', signal = new AbortController().signal) => entries.get(name)({ agent, rawInput, signal }),
  }
}

async function until(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return
    await delay(2)
  }
  assert.fail('fixture did not reach the expected state')
}

test('the current saved draft is required for one parallel launch and one rewrite', async t => {
  const gate = Promise.withResolvers()
  const env = fixture(t, new Map(), { childGate: gate.promise })
  await env.start()
  let command = env.run('deep-research', question)
  await until(() => env.asks.length === 1)
  assert.equal(env.children.length, 0)
  assert.match(env.asks[0].question.detail, /大纲版本 1/)
  assert.equal((await env.run('research-review')).kind, 'error')
  env.asks[0].answer('Request changes')
  await command
  command = env.run('research-edit', 'Revise runtime')
  await until(() => env.asks.length === 2)
  assert.match(env.asks[1].question.detail, /Runtime revised/)
  assert.equal(env.children.length, 0)
  env.asks[1].answer()
  await until(() => env.children.length === 3)
  assert.equal(env.children.every(child => child.disposed === 0), true)
  assert.equal((await env.run('research-review')).kind, 'error')
  gate.resolve()
  const result = await command
  assert.equal(result.kind, 'success')
  assert.match(result.text, /## 参考文献/)
  assert.doesNotMatch(result.text, /审阅未通过/)
  assert.equal(env.children.every(child => child.disposed === 1 && child.spec.delivery === 'caller'
    && child.spec.provider === 'spawn' && child.spec.filter.allow.join() === 'custom_search_tool,web_fetch'), true)
  assert.deepEqual(env.children.map(child => child.request), ['Runtime revised', 'Modules', 'Upgrade'].map(heading => ({ heading, question })))
  const writingCalls = env.inputs.filter(({ system }) => system.startsWith('Write a substantive'))
  assert.equal(writingCalls.length, 2)
  assert.ok(writingCalls.every(request => !Object.hasOwn(request, 'maxTokens')))
  const [writer] = writingCalls
  assert.equal(JSON.stringify(writer).includes(quote), true)
  assert.match(env.inputs.find(({ data }) => data.issues).data.originalReport, /# Report/)
  assert.equal((await env.run('research-review')).text, result.text)
  assert.deepEqual(env.table.get('root').findings.map(f => [f.childId, f.quote, f.offset]),
    env.children.map(c => [c.child.id, quote, 0]))
  assert.equal(env.children.length, 3)
  await env.stop()
})

test('a recovered draft can be approved and a partially sourced report marks gaps and review issues', async t => {
  const table = new Map([['root', { id: 'old', revision: 4, status: 'draft', model, headings, question }]])
  const env = fixture(t, table, { missing: 'Modules', alwaysReject: true })
  await env.start()
  const command = env.run('research-review')
  await until(() => env.asks.length === 1)
  assert.match(env.asks[0].question.detail, /大纲版本 4/)
  assert.equal(env.children.length, 0)
  env.asks[0].answer()
  const result = await command
  assert.match(result.text, /审阅未通过/)
  assert.match(result.text, /## Modules\n\n资料不足/)
  assert.match(result.text, /## 参考文献/)
  assert.equal(env.inputs.filter(({ system }) => system.startsWith('Check whether')).length, 2)
  await env.stop()
})

test('cancelling execution disposes the exact children and marks the run interrupted', async t => {
  const env = fixture(t, new Map(), { park: true })
  await env.start()
  const controller = new AbortController()
  const command = env.run('deep-research', question, controller.signal)
  await until(() => env.asks.length === 1)
  env.asks[0].answer()
  await until(() => env.children.length === 3)
  controller.abort()
  assert.equal((await command).kind, 'error')
  assert.equal(env.children.every(child => child.disposed === 1), true)
  assert.equal(env.table.get('root').status, 'interrupted')
  await env.stop()
})

test('reference deduplication keeps meaningful parameters and claims from each section', () => {
  const base = 'https://example.org/doc?version=24'
  const canonical = sourceUrl(base)
  assert.equal(sourceUrl(`${base}&utm_source=search#read`).key, canonical.key)
  assert.notEqual(sourceUrl('https://example.org/doc?version=22').key, canonical.key)
  assert.equal(sourceUrl('file:///C:/test'), null)
  const paper = fetchedPage({ url: base, statusCode: 200, body: { kind: 'html', content: '<p>Original</p>' } }, [
    { type: 'text', text: `Fetched ${base} (HTTP 200)\n\nExternal content\n\n${quote}` },
  ])
  const pages = new Map([[canonical.key, paper]])
  const evidence = checkEvidence({ summary: 'Summary', evidence: [
    { url: `${base}#usage`, quote, title: 'Release' },
    { url: base, quote: 'Completely fabricated evidence', title: 'Unsupported' },
  ] }, pages)
  assert.equal(evidence.evidence.length, 1)
  const report = aggregateEvidence([{ heading: 'First', result: evidence }, { heading: 'Second', result: evidence }])
  assert.deepEqual(report.references, [{ id: 'S1', title: 'Release', url: base }])
  assert.deepEqual(report.briefs.map(brief => brief.evidence[0].id), ['S1', 'S1'])
  assert.equal(fetchedPage({ url: base, statusCode: 404, body: { kind: 'text', content: quote } }), null)
})

test('page rereads and matching preserve versions, negation, and code', () => {
  const url = 'https://example.org/release'
  const text = 'In **v3.13** see [PEP 684](https://peps.python.org/pep-0684/). The option `--no-gil` is not enabled.'
  const page = fetchedPage({ url, statusCode: 200, body: { kind: 'text', content: text }, truncated: true })
  const pages = new Map([[url, page]])
  const excerpt = JSON.parse(pageExcerpt(pages, { url, keyword: 'PEP 684' }))
  assert.equal(excerpt.truncated, true)
  const rejected = []
  const good = 'In v3.13 see PEP 684. The option --no-gil is not enabled.'
  const quotes = [good, good.replace('3.13', '3.12'), good.replace('not ', '')]
  const result = checkEvidence({ summary: 'x'.repeat(3906),
    evidence: quotes.map(quote => ({ url, claim: 'A release finding', title: 'Release', quote })) }, pages, x => rejected.push(x))
  assert.equal(result.summary.length, 3600)
  assert.equal(result.evidence.length, 1)
  assert.equal(rejected.length, 2)
})

test('long quotes keep a complete source sentence and its original position', () => {
  const url = 'https://example.org/release'
  const sentence = 'The runtime now supports isolated workers for long-running processes.'
  const filler = 'Other features are documented here. '.repeat(15)
  const body = 'Introduction. ' + filler + sentence + ' Further material.'
  const page = fetchedPage({url, statusCode: 200, body: {kind: 'text', content: body}})
  const quote = (filler + sentence).slice(4, -6)
  const result = checkEvidence({summary:'', evidence:[{url, claim: sentence, quote}]}, new Map([[url,page]]))
  assert.equal(result.evidence[0].quote, sentence)
  assert.equal(result.evidence[0].offset, body.indexOf(sentence))
})

test('the default shared budget reserves network calls for one supplement', async t => {
  const counts = { custom_search_tool: 0, web_fetch: 0 }
  const env = fixture(t, new Map(), { burst: counts })
  await env.start()
  const command = env.run('deep-research', question)
  await until(() => env.asks.length > 0)
  env.asks[0].answer()
  const result = await command
  assert.match(result.text, /定向补查/)
  assert.equal(env.children.length, 6)
  assert.deepEqual(counts, { custom_search_tool: 15, web_fetch: 20 })
  const events = env.logs.mock.calls.map(c => JSON.parse(c.arguments[1]))
  const before = events.slice(0, events.findIndex(e => e.stage === 'supplement'))
  assert.equal(before.filter(e => e.stage === 'custom_search_tool/start').length, 13)
  assert.equal(before.filter(e => e.stage === 'web_fetch/start').length, 17)
  await env.stop()
})
