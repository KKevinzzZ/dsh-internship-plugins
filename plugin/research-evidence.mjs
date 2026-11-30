import { fromMarkdown } from 'mdast-util-from-markdown'
import { z } from 'zod'

const trackingParameters = new Set(['gclid', 'fbclid', 'msclkid', 'trk'])

export function sourceUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u0020\u007f]/u.test(value)) return null
  let url
  try { url = new URL(value) } catch { return null }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
  const link = url.href
  url.hash = ''
  const original = url.search.slice(1).split('&')
  const retained = original.filter(parameter => {
    const key = new URLSearchParams(parameter).keys().next().value?.toLowerCase()
    return key === undefined || (!key.startsWith('utm_') && !trackingParameters.has(key))
  })
  if (retained.length !== original.length) url.search = retained.join('&')
  return { link, key: url.href }
}

const noHeadingMarkup = z.string().trim().min(1).max(140).refine(title => !/[\r\n]/u.test(title))

export const outlineSchema = z.object({
  headings: z.array(noHeadingMarkup).min(3).max(5)
    .refine(headings => new Set(headings.map(title => title.normalize('NFKC').toLowerCase())).size === headings.length),
})

export const reviewerSchema = z.object({ issues: z.array(z.object({
  heading: z.string(), statement: z.string(), sourceIds: z.array(z.string()),
  kind: z.enum(['citation', 'wording', 'missing_source']), detail: z.string().min(1),
})) })

export const researchOutput = {
  type: 'object', additionalProperties: false,
  required: ['summary', 'evidence'],
  properties: {
    summary: { type: 'string', description: 'Findings, caveats, and gaps for your assigned heading.' },
    evidence: {
      type: 'array', description: 'Up to six short verbatim quotes from pages you read.',
      items: {
        type: 'object', additionalProperties: false,
        required: ['claim', 'url', 'title', 'quote'],
        properties: {
          claim: { type: 'string', description: 'One specific finding supported by this passage.' },
          url: { type: 'string' },
          title: { type: 'string' },
          quote: { type: 'string' },
        },
      },
    },
  },
}

function nodeText(node) {
  if (node.type === 'break') return ' '
  if (node.type === 'image') return node.alt ?? ''
  if (node.type === 'html' || node.type === 'definition') return ''
  if (typeof node.value === 'string') return node.value
  const inline = ['paragraph', 'heading', 'strong', 'emphasis', 'link', 'linkReference'].includes(node.type)
  return (node.children ?? []).map(nodeText).join(inline ? '' : ' ')
}

export function visibleText(markdown) {
  return nodeText(fromMarkdown(markdown)).normalize('NFKC').replace(/\s+/gu, ' ').trim()
}

function shortenPassage(page, offset, quote, claim) {
  if (quote.length <= 420) return { quote, offset }
  const segments = new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(page)
  const sentences = []
  for (let pos = offset; pos < offset + quote.length;) {
    const sentence = segments.containing(pos)
    if (!sentence) break
    const text = sentence.segment.trim()
    if (text) sentences.push({ quote: text, offset: sentence.index + sentence.segment.indexOf(text) })
    pos = sentence.index + sentence.segment.length
  }
  const words = new Set(claim.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [])
  const score = sentence => (sentence.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? []).filter(word => words.has(word)).length
  return sentences.sort((a, b) => score(b.quote) - score(a.quote))[0] ?? { quote, offset }
}

export function checkEvidence(structured, pages, reject = () => {}) {
  const evidence = []
  for (const [index, item] of (Array.isArray(structured?.evidence) ? structured.evidence : []).entries()) {
    const key = sourceUrl(item?.url)?.key
    const page = pages.get(key)
    const raw = typeof item?.quote === 'string' ? item.quote.trim() : ''
    // The quote can already be copied from the plain-text rereader.
    const literal = raw.normalize('NFKC').replace(/\s+/gu, ' ')
    const quote = literal && page?.body.includes(literal) ? literal : visibleText(raw)
    const claim = typeof item?.claim === 'string' ? item.claim.trim() : quote
    const offset = page?.body.indexOf(quote) ?? -1
    const reason = !page ? 'unread-url' : !quote || !claim ? 'empty-finding' : offset < 0 ? 'quote-not-found' : null
    if (reason) {
      reject({ index, reason })
      continue
    }
    const passage = shortenPassage(page.body, offset, quote, claim)
    evidence.push({ claim, ...passage, url: page.url.link,
      key: page.url.key, title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : page.url.link })
  }
  const summary = typeof structured?.summary === 'string' ? structured.summary.trim().slice(0, 3600) : ''
  return evidence.length ? { summary, evidence } : null
}

export function fetchedPage(value, content) {
  if (!Number.isInteger(value?.statusCode) || value.statusCode < 200 || value.statusCode >= 300) return null
  const rendered = content?.find(block => block.type === 'text')?.text
  const body = rendered?.startsWith('Fetched ') ? rendered.split('\n\n').slice(2).join('\n\n')
    : value?.body?.kind === 'text' ? value.body.content : ''
  const url = sourceUrl(value.url)
  if (!url || !body) return null
  const text = visibleText(body.replace(/\n*\(Content truncated\. Fetch a more specific URL or section for the full text\.\)\s*$/u, ''))
  return text ? { url, body: text, truncated: Boolean(value.truncated || rendered?.includes('(Content truncated.')) } : null
}

export function pageExcerpt(pages, { url, keyword, offset = 0 }) {
  const page = pages.get(sourceUrl(url)?.key)
  if (!page) return 'Page has not been read by this child.'
  if (!Number.isSafeInteger(offset) || offset < 0) return 'Offset must be a nonnegative integer.'
  const found = keyword ? page.body.indexOf(keyword, offset) : offset
  if (found < 0) return 'Keyword not found in acquired text.'
  const start = Math.min(page.body.length, Math.max(offset, found - (keyword ? 200 : 0)))
  const end = Math.min(page.body.length, start + 3000)
  return JSON.stringify({ url: page.url.link, start, nextOffset: end < page.body.length ? end : null,
    truncated: page.truncated, text: page.body.slice(start, end) })
}

export function aggregateEvidence(sections, references = new Map()) {
  const briefs = sections.map(({ heading, result }) => {
    if (!result) return { heading, status: '资料不足' }
    const evidence = result.evidence.map(item => {
      let reference = references.get(item.key)
      if (!reference) {
        reference = { id: `S${references.size + 1}`, title: item.title, url: item.url }
        references.set(item.key, reference)
      }
      return { id: reference.id, claim: item.claim, quote: item.quote }
    })
    return { heading, summary: result.summary, evidence }
  })
  return { briefs, references: [...references.values()] }
}

const citationPattern = /\[(S\d+)\]/gu
const externalUrl = /https?:\/\/[^\s<>\])]+/giu
const markdownLink = /!?\[([^\]\n]*)\]\([^\n]*?\)|^\s*\[[^\]\n]+\]:[^\n]*/gmu

export function citationIssues(body, briefs, references) {
  const known = new Set(references.map(({ id }) => id))
  const ids = [...body.matchAll(citationPattern)].map(match => match[1])
  const issues = []
  if (!ids.some(id => known.has(id))) issues.push('正文缺少有效的 [S编号] 行内引用。')
  for (const id of new Set(ids.filter(id => !known.has(id)))) issues.push(`正文引用了未核实的编号 [${id}]。`)
  if (body.search(externalUrl) !== -1 || body.search(markdownLink) !== -1) issues.push('正文只能使用分配的引用编号。')
  const headings = [...body.matchAll(/^## (.+)$/gmu)]
  for (const { heading, evidence } of briefs) {
    const position = headings.findIndex(match => match[1].trim() === heading)
    if (position < 0) {
      issues.push(`缺少章节「${heading}」。`)
      continue
    }
    const start = headings[position].index + headings[position][0].length
    const section = body.slice(start, headings[position + 1]?.index)
    if (evidence && !evidence.some(({ id }) => section.includes(`[${id}]`))) issues.push(`「${heading}」缺少本节来源引用。`)
    if (!evidence && !section.includes('资料不足')) issues.push(`「${heading}」需标明资料不足。`)
  }
  return issues
}

function escapeLabel(text) {
  return text.replace(/[\r\n]+/gu, ' ').replace(/[\\\[\]<>]/gu, '\\$&')
}

export function renderReport(body, references, issues, reviewFailure) {
  const known = new Set(references.map(({ id }) => id))
  const safeBody = body.replace(markdownLink, '$1').replace(externalUrl, '')
    .replace(citationPattern, (token, id) => known.has(id) ? token : '（引用待核实）')
  const warning = issues.length === 0 ? '' : `> 审阅未通过。待核实项\n>\n${issues.map(issue => `> - ${escapeLabel(issue)}`).join('\n')}\n\n`
  const incomplete = reviewFailure ? `> 自动审阅未完成（${reviewFailure}）。请复核正文及引用。\n\n` : ''
  const used = new Set([...safeBody.matchAll(citationPattern)].map(match => match[1]))
  const links = references.filter(({ id }) => used.has(id) || issues.length > 0)
    .map(({ id, title, url }) => `- [${id}] [${escapeLabel(title)}](<${url.replace(/[<>]/gu, char => encodeURIComponent(char))}>)`)
  return `${incomplete}${warning}${safeBody.trim()}\n\n## 参考文献\n\n${links.join('\n')}`
}
