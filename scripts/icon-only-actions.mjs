const actions = new Set([
  'Plus',
  'Pencil',
  'Edit',
  'SquarePen',
  'Trash',
  'Trash2',
  'Download',
  'FileDown',
  'Search',
  'ArrowLeft',
  'ArrowRight',
])

function checkActions(context) {
  const icons = new Set()
  return {
    ImportDeclaration(node) {
      if (node.source.value !== 'lucide-react') return
      for (const spec of node.specifiers) {
        if (actions.has(spec.imported?.name)) icons.add(spec.local.name)
      }
    },
    JSXElement(node) {
      const { name, attributes } = node.openingElement
      if (!['Button', 'button'].includes(name.name)) return
      const has = (key) => attributes.some((a) => a.name?.name === key && a.value)
      if (has('role') || has('href') || has('aria-expanded') || has('aria-pressed')) return
      // Only inspect simple actions. Structured rows and composite controls need visual review.
      const content = node.children.filter((child) =>
        child.type === 'JSXText'
          ? child.value.trim()
          : child.expression?.type !== 'JSXEmptyExpression',
      )
      const elements = content.filter((child) => child.type === 'JSXElement')
      if (elements.length !== 1 || !icons.has(elements[0].openingElement.name.name)) return
      if (content.length > 1) {
        context.report({
          node,
          message:
            'Prefer an icon-only action. Move the label to aria-label and title unless the visible text is essential.',
        })
      } else if (
        !attributes.some((a) => a.type === 'JSXSpreadAttribute') &&
        (!has('title') || !(has('aria-label') || has('aria-labelledby')))
      ) {
        context.report({
          node,
          message: 'Give this icon action a localized accessible name and title.',
        })
      }
    },
  }
}

export default {
  meta: { name: 'ashbal' },
  rules: { 'icon-only-actions': { create: checkActions } },
}
