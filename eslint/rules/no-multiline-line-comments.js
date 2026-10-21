// Flags consecutive `//` lines (no blank line) as a multi-line comment that should be one line.
export default {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Disallow multi-line `//` comments spanning consecutive lines'
    },
    schema: [],
    messages: {
      consolidate: 'Consolidate this multi-line `//` comment into a single line ({{count}} lines).'
    }
  },

  create(context) {
    const sourceCode = context.sourceCode

    return {
      'Program:exit'() {
        // Only standalone `//` comments form a logical multi-line comment; trailing ones are ignored.
        const comments = sourceCode.getAllComments().filter((comment) => {
          if (comment.type !== 'Line') return false
          const lineStart = sourceCode.getIndexFromLoc({line: comment.loc.start.line, column: 0})
          const before = sourceCode.text.slice(lineStart, comment.range[0])
          return before.trim() === ''
        })

        // A group is consecutive `//` lines with no blank line between them.
        let group = []
        const flush = () => {
          if (group.length > 1) {
            context.report({
              loc: {
                start: group[0].loc.start,
                end: group.at(-1).loc.end
              },
              messageId: 'consolidate',
              data: {count: group.length}
            })
          }
          group = []
        }

        for (const comment of comments) {
          const previous = group.at(-1)
          if (previous && comment.loc.start.line === previous.loc.end.line + 1) {
            group.push(comment)
          } else {
            flush()
            group = [comment]
          }
        }
        flush()
      }
    }
  }
}
