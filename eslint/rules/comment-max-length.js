// Flags any comment line (line or block) whose text exceeds the max length.
export default {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Disallow comment lines longer than the configured max length'
    },
    schema: [
      {
        type: 'object',
        properties: {
          max: {type: 'integer', minimum: 1}
        },
        additionalProperties: false
      }
    ],
    messages: {
      tooLong: 'Comment is {{length}} characters; the max is {{max}}. Rewrite it shorter.'
    }
  },

  create(context) {
    const max = context.options[0]?.max ?? 100
    const sourceCode = context.sourceCode

    return {
      'Program:exit'() {
        for (const comment of sourceCode.getAllComments()) {
          const raw = sourceCode.text.slice(comment.range[0], comment.range[1])
          const lines = raw.split('\n')
          const startLine = comment.loc.start.line
          for (const [i, line] of lines.entries()) {
            if (line.length > max) {
              context.report({
                loc: {
                  start: {line: startLine + i, column: comment.loc.start.column},
                  end: {line: startLine + i, column: comment.loc.start.column + line.length}
                },
                messageId: 'tooLong',
                data: {length: line.length, max}
              })
            }
          }
        }
      }
    }
  }
}
