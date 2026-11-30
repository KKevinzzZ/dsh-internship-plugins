import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { formatFetchOutput } from '@deepseek-ai/dsh-tool-web'
import { pageExcerpt } from './research-evidence.mjs'
import { EntryGroup } from '@deepseek-ai/cordis-plugin-loader'
import { apply as registerResearch, inject as researchServices } from './deep-research.mjs'

export const name = 'internship-deep-research'
export const inject = [...researchServices, 'loader']

const adapters = {
  createUserMessage,
  pageContent(result) {
    const value = result.value
    return [{ type: 'text', text: formatFetchOutput(value, Math.max(2048, value.body.content.length * 4 + 8192)) }]
  },
  recallTool(pages) {
    return defineTool({
      name: 'b3_read_page', description: 'Read a passage from a page this child already fetched. Offset is zero-based. Optionally find a keyword after that offset.',
      parameters: { url: { type: 'string', required: true }, keyword: { type: 'string' }, offset: { type: 'integer' } },
      output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
      async execute(args) { return pageExcerpt(pages, args) },
    })
  },
}

export async function apply(ctx, config) {
  await registerResearch(ctx, config, adapters)
  const group = new EntryGroup(ctx, ctx.fiber.entry.parent.tree)
  ctx.effect(() => () => group.stop())
  await group.update([{
    id: 'internship-research-client',
    name: new URL('./research-web/host.mjs', import.meta.url).href,
  }])
}
