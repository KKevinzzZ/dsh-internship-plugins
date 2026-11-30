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
  const startMessages = []
  const published = []
  const titles = []
  const progress = []
  const waits = []
  let title = options.title
  let background
  const agent = {
    id: 'root', status: 'idle', model: { current: () => model }, session: { lastTurn: 0 },
    inbox: { nextTurn: [], nextStep: [] },
    steer(message) { startMessages.push(message); this.session.lastTurn = 1 },
    async whenIdle() {},
  }
  let guard
  let teardown
  const ctx = {
    effect(register) { teardown = register() },
    on(event, handler) {
      const previous = hooks.get(event)
      hooks.set(event, previous ? (...args) => { previous(...args); return handler(...args) } : handler)
    },
    agents: { get: id => id === agent.id ? agent : undefined, list: () => [agent], turnBoundaryOf: session => session },
    storageDomain: { open: async () => ({ table: () => ({ get: key => table.get(key), put: async (key, value) => table.set(key, value) }), close: async () => {} }) },
    commands: {
      register: entry => entries.set(entry.name, entry.handler),
      async execute(owner, line, _attachments, signal) {
        const result = await entries.get(line.slice(1))({ agent: owner, rawInput: '', signal })
        published.push(result)
        return { result }
      },
    },
    jobs: {
      start(spec) {
        assert.equal(spec.owner, agent.id)
        background = spec.run({ id: 'research-job', updateProgress: line => progress.push(line) })
        return 'research-job'
      },
      wait(id, _timeoutMs, owner) {
        assert.equal(id, 'research-job')
        assert.equal(owner, agent.id)
        waits.push(published.length)
        return background.done
      },
    },
    sessions: { async flush() {} },
    sessionTitle: {
      get: () => title,
      rename(session, text) {
        assert.equal(session, agent.session)
        titles.push(text)
        title = { title: text }
      },
    },
    logger: { warn(message, error) { assert.fail(`${message} ${error}`) } },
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
      let finish = 'stop'
      if (request.system.startsWith('You plan')) text = JSON.stringify({ headings: data.feedback ? ['Runtime revised', ...headings.slice(1)] : headings })
      else if (request.system.startsWith('Check whether')) {
        await options.reviewGate
        const response = options.reviewResponses?.shift()
        text = response?.text ?? JSON.stringify({ issues: options.alwaysReject ? [{ kind: 'wording', heading: 'Modules', statement: 'Version', sourceIds: [], detail: '核对版本' }] : [] })
        finish = response?.finish ?? 'stop'
      }
      else text = '# Report\n\n' + data.summaries.map(({ heading, evidence = [] }) =>
        `## ${heading}\n\n${evidence.length ? `Summary ${data.issues || options.citedDraft ? `[${evidence[0].id}]` : ''}` : '资料不足'}`).join('\n\n')
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'usage', usage: { inputTokens: 80, outputTokens: 10 } }
      yield { type: 'finish', reason: { kind: finish } }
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
    table, asks, children, inputs, logs, startMessages, published, titles, progress, waits,
    waitForResearch: () => background.done,
    cancelResearch: () => background.cancel(),
    start: () => apply(ctx, options.config, { createUserMessage: data => data, recallTool: () => ({}), pageContent: r => r.content }),
    stop: () => teardown(),
    preStep: (messages, next) => hooks.get('agent/pre-step')({ agent, messages, step: 1, signal: new AbortController().signal }, next),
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
  assert.equal(env.startMessages.length, 1)
  assert.deepEqual(env.titles, [question])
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
  assert.match((await command).text, /已在后台启动/)
  await until(() => env.children.length === 3)
  assert.deepEqual(env.progress, ['子 agent 正在并行检索（0/3 已结束）'])
  assert.equal(env.children.every(child => child.disposed === 0), true)
  assert.match((await env.run('research-review')).text, /仍在后台运行/)
  assert.equal((await env.run('deep-research', question)).kind, 'error')
  assert.equal(env.published.length, 0)
  gate.resolve()
  assert.equal((await env.waitForResearch()).status, 'completed')
  assert.deepEqual(env.progress.slice(3), [
    '子 agent 正在并行检索（3/3 已结束）',
    '正在撰写研究报告',
    '正在审阅报告的结论和引用',
    '正在根据审阅意见修改报告',
    '正在复审报告',
    '正在保存报告并发送到会话',
  ])
  assert.equal(env.published.length, 1)
  const [result] = env.published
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
  assert.equal(env.startMessages.length, 1)
  assert.deepEqual(env.titles, [question])
  assert.deepEqual(env.table.get('root').findings.map(f => [f.childId, f.quote, f.offset]),
    env.children.map(c => [c.child.id, quote, 0]))
  assert.equal(env.children.length, 3)
  await env.stop()
})

test('a recovered draft can be approved and a partially sourced report marks gaps and review issues', async t => {
  const table = new Map([['root', { id: 'old', revision: 4, status: 'draft', model, headings, question }]])
  const env = fixture(t, table, { missing: 'Modules', alwaysReject: true })
  await env.start()
  assert.equal(env.startMessages.length, 1)
  assert.deepEqual(env.titles, [question])
  const [startMessage] = env.startMessages
  assert.deepEqual(await env.preStep([startMessage], () => assert.fail('marker must not request a model step')),
    { kind: 'enter', messages: [] })
  const userMessage = { source: { kind: 'user' }, content: [{ type: 'text', text: 'Ordinary prompt' }] }
  assert.deepEqual(await env.preStep([startMessage, userMessage],
    async () => ({ kind: 'enter', messages: [startMessage, userMessage] })), { kind: 'enter', messages: [userMessage] })
  const command = env.run('research-review')
  await until(() => env.asks.length === 1)
  assert.match(env.asks[0].question.detail, /大纲版本 4/)
  assert.equal(env.children.length, 0)
  env.asks[0].answer()
  assert.match((await command).text, /已在后台启动/)
  await env.waitForResearch()
  const [result] = env.published
  assert.match(result.text, /审阅未通过/)
  assert.match(result.text, /## Modules\n\n资料不足/)
  assert.match(result.text, /## 参考文献/)
  assert.equal(env.inputs.filter(({ system }) => system.startsWith('Check whether')).length, 2)
  await env.stop()
})

test('research titles use the first phrase and preserve an existing title', async t => {
  for (const title of [undefined, { title: 'My title' }]) {
    const env = fixture(t, new Map(), { title })
    await env.start()
    const command = env.run('deep-research', '比较 Node.js 22 和 24，给出官方文档。')
    await until(() => env.asks.length === 1)
    assert.deepEqual(env.titles, title ? [] : ['比较 Node.js 22 和 24'])
    env.asks[0].answer('Request changes')
    await command
    await env.stop()
  }
})

test('the Reviewer uses the model output budget and retries a truncated response', async t => {
  const env = fixture(t, new Map(), { citedDraft: true, reviewResponses: [{ text: '{"issues":', finish: 'max-tokens' }] })
  await env.start()
  const command = env.run('deep-research', question)
  await until(() => env.asks.length === 1)
  env.asks[0].answer()
  await command
  assert.equal((await env.waitForResearch()).status, 'completed')
  assert.doesNotMatch(env.published[0].text, /审阅未通过|自动审阅未完成/)
  const calls = env.inputs.filter(({ system }) => system.startsWith('Check whether'))
  assert.equal(calls.length, 2)
  assert.ok(calls.every(request => !Object.hasOwn(request, 'maxTokens')))
  assert.match(calls[1].system, /report every distinct issue/)
  assert.equal(env.inputs.filter(({ system }) => system.startsWith('Write a substantive')).length, 1)
  await env.stop()
})

test('invalid reviewer responses publish the report with an incomplete review status and a reason', async t => {
  const env = fixture(t, new Map(), { citedDraft: true, reviewResponses: [{ text: '{}' }, { text: 'not JSON' }] })
  await env.start()
  const command = env.run('deep-research', question)
  await until(() => env.asks.length === 1)
  env.asks[0].answer()
  await command
  assert.equal((await env.waitForResearch()).status, 'completed')
  const [{ text }] = env.published
  assert.match(text, /自动审阅未完成（审阅模型返回的格式无效）/)
  assert.match(text, /## 参考文献/)
  assert.doesNotMatch(text, /审阅未通过/)
  assert.equal(env.inputs.filter(({ system }) => system.startsWith('Write a substantive')).length, 1)
  const events = env.logs.mock.calls.map(c => JSON.parse(c.arguments[1]))
  assert.equal(events.find(e => e.stage === 'reviewer/result').failureCode, 'invalid-review-format')
  assert.equal(events.find(e => e.stage === 'reviewer/result').issues, 0)
  await env.stop()
})

test('writing, rewriting and full-report review use no separate request timer', async t => {
  const timers = []
  const realTimeout = AbortSignal.timeout
  t.mock.method(AbortSignal, 'timeout', ms => {
    timers.push(ms)
    return realTimeout(ms)
  })
  const env = fixture(t)
  await env.start()
  const command = env.run('deep-research', question)
  await until(() => env.asks.length === 1)
  env.asks[0].answer()
  await command
  assert.equal((await env.waitForResearch()).status, 'completed')
  const reviews = env.inputs.filter(({ system }) => system.startsWith('Check whether'))
  assert.equal(reviews.length, 2)
  assert.ok(env.inputs.some(({ data }) => data.originalReport))
  for (const { data } of reviews) {
    assert.deepEqual(data.briefs.map(({ heading }) => heading), headings)
    for (const heading of headings) assert.ok(data.body.includes(`## ${heading}`))
  }
  assert.deepEqual(timers.toSorted((a, b) => a - b),
    [5000, 5000, 5000, 60_000, 180_000, 180_000, 180_000])
  assert.doesNotMatch(env.published[0].text, /自动审阅未完成/)
  await env.stop()
})

test('a review can finish after the former overall deadline and collects its own settlement', async t => {
  const formerDeadline = new AbortController()
  const reviewGate = Promise.withResolvers()
  const realTimeout = AbortSignal.timeout
  t.mock.method(AbortSignal, 'timeout', ms => ms === 420_000 ? formerDeadline.signal : realTimeout(ms))
  const env = fixture(t, new Map(), { citedDraft: true, reviewGate: reviewGate.promise })
  await env.start()
  const command = env.run('deep-research', question)
  await until(() => env.asks.length === 1)
  env.asks[0].answer()
  await command
  await until(() => env.inputs.some(({ system }) => system.startsWith('Check whether')))
  formerDeadline.abort(new DOMException('Former deadline elapsed', 'TimeoutError'))
  const [reviewCall] = env.inputs.filter(({ system }) => system.startsWith('Check whether'))
  assert.equal(reviewCall.signal.aborted, false)
  assert.deepEqual(env.waits, [])
  assert.deepEqual(env.published, [])
  reviewGate.resolve()
  assert.equal((await env.waitForResearch()).status, 'completed')
  assert.equal(env.published.length, 1)
  assert.deepEqual(env.waits, [1])
  assert.doesNotMatch(env.published[0].text, /自动审阅未完成/)
  assert.match(env.published[0].text, /## 参考文献/)
  await env.stop()
})

test('cancelling execution disposes the exact children and marks the run interrupted', async t => {
  const env = fixture(t, new Map(), { park: true })
  await env.start()
  const controller = new AbortController()
  const command = env.run('deep-research', question, controller.signal)
  await until(() => env.asks.length === 1)
  env.asks[0].answer()
  assert.match((await command).text, /已在后台启动/)
  await until(() => env.children.length === 3)
  controller.abort()
  assert.equal(env.children.every(child => child.disposed === 0), true)
  env.cancelResearch()
  assert.equal((await env.waitForResearch()).status, 'killed')
  assert.match(env.published[0].text, /已取消/)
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

test('the unlimited experiment mode admits network calls beyond the fixed budget', async t => {
  const counts = { custom_search_tool: 0, web_fetch: 0 }
  const env = fixture(t, new Map(), { burst: counts, config: { budgetMode: 'unlimited' } })
  await env.start()
  const command = env.run('deep-research', question)
  await until(() => env.asks.length > 0)
  env.asks[0].answer()
  await command
  assert.equal((await env.waitForResearch()).status, 'failed')
  const events = env.logs.mock.calls.map(c => JSON.parse(c.arguments[1]))
  const before = events.slice(0, events.findIndex(e => e.stage === 'supplement'))
  assert.equal(before.filter(e => e.stage === 'custom_search_tool/start').length, 36)
  assert.equal(before.filter(e => e.stage === 'web_fetch/start').length, 36)
  await env.stop()
})

test('the default fixed budget reserves network calls for one supplement', async t => {
  const counts = { custom_search_tool: 0, web_fetch: 0 }
  const env = fixture(t, new Map(), { burst: counts })
  await env.start()
  const command = env.run('deep-research', question)
  await until(() => env.asks.length > 0)
  env.asks[0].answer()
  assert.match((await command).text, /已在后台启动/)
  assert.equal((await env.waitForResearch()).status, 'failed')
  const [result] = env.published
  assert.match(result.text, /定向补查/)
  assert.equal(env.children.length, 6)
  assert.deepEqual(counts, { custom_search_tool: 17, web_fetch: 23 })
  assert.ok(env.progress.includes('正在补查缺少的证据（3/3 已结束）'))
  const events = env.logs.mock.calls.map(c => JSON.parse(c.arguments[1]))
  const before = events.slice(0, events.findIndex(e => e.stage === 'supplement'))
  assert.equal(before.filter(e => e.stage === 'custom_search_tool/start').length, 15)
  assert.equal(before.filter(e => e.stage === 'web_fetch/start').length, 20)
  await env.stop()
})
