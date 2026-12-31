// jsx-a11y treats custom icon components as potential text and cannot
// distinguish a standalone input from one named by a wrapping label.
function checkLabels(context) {
  const icons = new Set(['svg'])
  const labelledIds = new Set()
  const fields = []
  return {
    ImportDeclaration(node) {
      if (node.source.value === 'lucide-react') {
        for (const specifier of node.specifiers) icons.add(specifier.local.name)
      }
    },
    JSXElement(node) {
      const { name, attributes } = node.openingElement
      const tag = name.name
      const attr = (key) => attributes.find((a) => a.name?.name === key)
      if (tag === 'label' && attr('htmlFor')?.value) {
        labelledIds.add(context.sourceCode.getText(attr('htmlFor').value))
      }
      if (
        attr('aria-label') ||
        attr('aria-labelledby') ||
        attributes.some((a) => a.type === 'JSXSpreadAttribute')
      )
        return
      if (tag === 'button' || tag === 'Button' || tag === 'Toggle') {
        const content = node.children.filter(
          (child) => child.type !== 'JSXText' || child.value.trim(),
        )
        if (
          content.length &&
          content.every((child) => icons.has(child.openingElement?.name.name))
        ) {
          context.report({ node, message: 'Give this icon button a localized accessible name.' })
        }
      }
      if (
        !['input', 'textarea', 'select'].includes(tag) ||
        attr('type')?.value?.value === 'hidden' ||
        attr('hidden')?.value === null
      )
        return
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (parent.openingElement?.name.name === 'label') return
      }
      const id = attr('id')?.value
      fields.push({ node, id: id && context.sourceCode.getText(id) })
    },
    'Program:exit'() {
      for (const { node, id } of fields) {
        if (!id || !labelledIds.has(id))
          context.report({
            node,
            message: 'Name this field using a label, aria-label or aria-labelledby.',
          })
      }
    },
  }
}

export default { meta: { name: 'ashbal' }, rules: { 'control-labels': { create: checkLabels } } }
