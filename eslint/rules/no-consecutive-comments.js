// Flags two or more consecutive YAML comment lines as a block that should be consolidated; mirrors eslint/rules/no-multiline-line-comments.js for YAML, where a comment is any `# ...` line.
export default {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Disallow two or more consecutive YAML comment lines'
    },
    schema: [],
    messages: {
      consolidate: 'Consolidate this run of {{count}} comment lines into one.'
    }
  },

  create(context) {
    const sourceCode = context.sourceCode

    return {
      'Program:exit'() {
        const comments = sourceCode.getAllComments()

        // A group is consecutive comment lines with no non-comment line between them.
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
          // A blank line between comments breaks the run; only line-adjacent comments count as one.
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
