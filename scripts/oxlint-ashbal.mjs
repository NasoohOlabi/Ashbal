import { relative } from 'node:path'
import controls from './control-labels.mjs'
import ratchet from './oxlint-ratchet.json' with { type: 'json' }

// The integrity test runs the same visitors with every exemption disabled.
const audit = process.env.ASHBAL_OXLINT_AUDIT === '1'

function staticText(node) {
  if (node?.type === 'JSXExpressionContainer') return staticText(node.expression)
  if (node?.type === 'JSXText' || node?.type === 'Literal') return node.value
  if (node?.type === 'TemplateLiteral' && !node.expressions.length)
    return node.quasis[0].value.cooked
}

function memberName(node) {
  if (node.type === 'MemberExpression') {
    return node.computed ? staticText(node.property) : node.property.name
  }
}

function validated(node) {
  const parent = node.parent
  if (parent.type !== 'CallExpression' || parent.arguments[0] !== node) return false
  const method = memberName(parent.callee)
  return (
    ['parse', 'safeParse', 'parseAsync', 'safeParseAsync'].includes(method) &&
    !['JSON', 'Date'].includes(parent.callee.object.name)
  )
}

function backendImport(node) {
  const path = staticText(node)
  return (
    typeof path === 'string' && /(?:^|\/)\.\.\/(?:server|functions|telegram)(?:\/|$)/.test(path)
  )
}

const genericLabels = new Set(['View', 'Open', 'Details', 'عرض', 'فتح', 'التفاصيل'])

// Only treat a localized label as generic when both languages are known.
function labelText(child) {
  const expression = child.expression
  if (
    expression?.type === 'CallExpression' &&
    expression.callee.name === 'tr' &&
    expression.arguments.length === 2
  ) {
    const [en, ar] = expression.arguments.map(staticText)
    if (genericLabels.has(ar)) return en
  }
  if (
    expression?.type === 'ConditionalExpression' &&
    genericLabels.has(staticText(expression.alternate))
  ) {
    return staticText(expression.consequent)
  }
  return staticText(child)
}

function buttonText(node) {
  let text = ''
  for (const child of node.children) {
    if (child.expression?.type === 'JSXEmptyExpression') continue
    const part = child.children ? buttonText(child) : labelText(child)
    if (typeof part !== 'string') return
    text += part
  }
  return text
}

const checks = {
  'no-dir-auto': {
    message: 'Inherit the page direction or set an explicit direction for mixed-script content.',
    JSXAttribute: (node) => node.name.name === 'dir' && staticText(node.value) === 'auto',
  },
  'no-number-input': {
    message: 'Use a text input with inputMode="numeric" and validate the value explicitly.',
    JSXAttribute: (node) =>
      node.name.name === 'type' &&
      node.parent.name.name === 'input' &&
      staticText(node.value) === 'number',
  },
  'no-raw-fetch': {
    message: 'Use accountFetch or sessionFetch, or put the transport in src/api/.',
    allow: (file) =>
      file === 'src/accountRequest.ts' ||
      file === 'src/sessionFetch.ts' ||
      file.startsWith('src/api/'),
    CallExpression: (node) => node.callee.name === 'fetch',
  },
  'no-raw-json-parse': {
    message:
      'Validate parsed JSON immediately with schema.parse(JSON.parse(text)) or schema.safeParse.',
    CallExpression: (node) =>
      memberName(node.callee) === 'parse' && node.callee.object.name === 'JSON' && !validated(node),
  },
  'no-direct-url-state': {
    message: 'Use src/queryState.ts or a src/navigation/ helper to manage URLs and history.',
    allow: (file) => file === 'src/queryState.ts' || file.startsWith('src/navigation/'),
    NewExpression: (node) => node.callee.name === 'URLSearchParams',
    MemberExpression(node) {
      if (!['pushState', 'replaceState'].includes(memberName(node))) return false
      const target = node.object
      return (
        target.name === 'history' ||
        (memberName(target) === 'history' && target.object.name === 'window')
      )
    },
  },
  'no-legacy-backend-imports': {
    message: 'Move shared contracts to shared/ and access backend behavior through the API.',
    ImportDeclaration: (node) => backendImport(node.source),
    ExportNamedDeclaration: (node) => backendImport(node.source),
    ExportAllDeclaration: (node) => backendImport(node.source),
    ImportExpression: (node) => backendImport(node.source),
    CallExpression: (node) => node.callee.name === 'require' && backendImport(node.arguments[0]),
  },
  'no-redundant-destination-buttons': {
    message: 'Make the whole row or card a link or button named by its visible heading.',
    JSXElement(node) {
      const { name, attributes } = node.openingElement
      return (
        name.name === 'button' &&
        !attributes.some((a) => ['aria-expanded', 'role'].includes(a.name?.name)) &&
        genericLabels.has(buttonText(node)?.trim())
      )
    },
  },
  'no-unsafe-type-assertion': {
    message: 'Narrow the value or validate it with a Zod schema instead of asserting its type.',
    TSAsExpression(node) {
      const name = node.typeAnnotation.typeName
      return (
        name?.name !== 'const' &&
        name?.name !== 'CSSProperties' &&
        !(name?.left?.name === 'React' && name.right.name === 'CSSProperties')
      )
    },
  },
}

const rules = { ...controls.rules }
for (const [name, { message, allow, ...checksByNode }] of Object.entries(checks)) {
  const legacy = new Set(audit ? [] : ratchet[name])
  rules[name] = {
    createOnce(context) {
      const visitors = {
        before() {
          const file = relative(context.cwd, context.filename).replaceAll('\\', '/')
          return (
            /^(src|shared)\//.test(file) &&
            !/\.(test|spec)\.[^/]+$/.test(file) &&
            !allow?.(file) &&
            !legacy.has(file)
          )
        },
      }
      for (const [type, matches] of Object.entries(checksByNode)) {
        visitors[type] = (node) => {
          if (matches(node)) context.report({ node, message })
        }
      }
      return visitors
    },
  }
}

export default { meta: controls.meta, rules }
