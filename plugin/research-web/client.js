window.__ModuleLoader__.load({
  id: 'dsh-internship-research-web',
  factory(require) {
    const { createElement: h } = require('react')
    const { MarkdownText } = require('@deepseek-ai/dsh-client-ui-primitives')
    const labels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' }

    function ResearchCommand({ node }) {
      const output = node.outcome?.text
      if (node.outcome?.kind === 'success' && /\n## 参考文献\n/u.test(output ?? '')) {
        return h(MarkdownText, { text: output, labels, omitHtml: true })
      }
      return h('div', { role: 'status' }, output ?? '研究操作已提交。')
    }

    return {
      inject: ['uiConversation', 'slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.chat.commandview', function* () {
          for (const name of ['deep-research', 'research-edit', 'research-review']) {
            yield ctx.slots.register({ name: 'conversation.chat.commandview', key: name }, ResearchCommand)
          }
        })

        const events = ctx.uiConversation.events
        const input = events.entries().find(definition => definition.kind === 'input-message' && definition.target === 'chat')
        if (!input) throw new Error('B3 requires the DSH Chat input-message definition.')

        // Show the command's question in Chat even when this session has no model turns.
        events.register({
          ...input,
          kind: 'internship-research-question',
          match(event) {
            return event.type === 'command/run' && event.data.name === 'deep-research' && event.data.args?.trim()
              ? { id: event.data.commandId, role: 'start' }
              : null
          },
          start(context, match, reader) {
            const { event } = match
            const renderEvent = {
              ...event, type: 'user/message', surfaceOp: 'append',
              data: {
                id: event.data.commandId,
                source: { kind: 'user' },
                content: [{ type: 'text', text: `/deep-research ${event.data.args.trim()}` }],
              },
            }
            return input.start(context, { ...match, event: renderEvent }, reader)
          },
        })
      },
    }
  },
})
