import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

const replacements = new Map()
for (const [side, edge] of [
  ['left', 'start'],
  ['right', 'end'],
]) {
  replacements.set(side, `inset-inline-${edge}`)
  for (const prefix of ['margin', 'padding', 'border']) {
    replacements.set(`${prefix}-${side}`, `${prefix}-inline-${edge}`)
  }
  for (const suffix of ['width', 'color', 'style']) {
    replacements.set(`border-${side}-${suffix}`, `border-inline-${edge}-${suffix}`)
  }
  replacements.set(`border-top-${side}-radius`, `border-start-${edge}-radius`)
  replacements.set(`border-bottom-${side}-radius`, `border-end-${edge}-radius`)
  replacements.set(`text-align: ${side}`, `text-align: ${edge}`)
  replacements.set(`float: ${side}`, `float: inline-${edge}`)
}

function maskCss(source) {
  const exemptStarts = new Set()
  const exemptEnds = new Set()
  // Keep offsets stable and hide delimiters in strings, escapes and comments.
  const css = source.replace(
    /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\[\s\S]/g,
    (token, offset) => {
      if (!token.startsWith('/*')) return 'x'.repeat(token.length)
      if (/^rtl-physical-ok:\s*\S/.test(token.slice(2, -2).trim())) {
        // Bind to one declaration, even when several share a line.
        const lineStart = source.lastIndexOf('\n', offset) + 1
        const before = source.slice(lineStart, offset).trimEnd()
        const end = offset + token.length
        const gap = /^[ \t]*(?:\r?\n[ \t]*)?/.exec(source.slice(end))[0]
        const next = end + gap.length
        if (before.endsWith(';') || before.endsWith('}')) {
          exemptEnds.add(lineStart + before.length - 1)
        } else if (source[next] === ';' || source[next] === '}') {
          exemptEnds.add(next)
        } else exemptStarts.add(next)
      }
      return ' '.repeat(token.length)
    },
  )
  return { css, exemptStarts, exemptEnds }
}

function direction(statement) {
  const declaration = /^\s*([a-z-]+)\s*:\s*([\s\S]*)$/i.exec(statement)
  if (!declaration) return
  const property = declaration[1].toLowerCase()
  const value = declaration[2]
    .replace(/!\s*important\s*$/i, '')
    .trim()
    .toLowerCase()
  const physical =
    property === 'text-align' || property === 'float' ? `${property}: ${value}` : property
  const logical = replacements.get(physical)
  if (logical) return { physical, logical, value }
}

export function scanCssForPhysicalDirections(source, filePath) {
  const { css, exemptStarts, exemptEnds } = maskCss(source)
  const findings = []
  // Only ; and } terminate declarations. A { starts a rule, even when its
  // selector looks like a property (e.g. left:hover or @supports (left: 0)).
  const blocks = [[]]
  const fullBleed = new Set()
  let start = 0
  let depth = 0
  let line = 1
  let lastOffset = 0
  for (const { 0: token, index } of css.matchAll(/[()[\]{};]/g)) {
    if (
      token === '(' ||
      token === '[' ||
      (token === '{' && (depth || /^\s*--[\w-]+\s*:/.test(css.slice(start, index))))
    ) {
      depth++
      continue
    }
    if (depth) {
      if (token === ')' || token === ']' || token === '}') depth--
      continue
    }

    const statement = css.slice(start, index)
    start = index + 1
    if (token === '{') {
      blocks.push([])
      continue
    }

    const block = blocks.at(-1)
    const declaration = direction(statement)
    if (declaration) {
      const { physical, logical, value } = declaration
      const offset = index - statement.trimStart().length
      line += source.slice(lastOffset, offset).split('\n').length - 1
      lastOffset = offset
      const finding = { filePath, line, physical, logical }
      if (physical === 'left' || physical === 'right') {
        block.push({ finding, zero: /^0(?:px|%)?$/.test(value) })
      }
      if (!exemptStarts.has(offset) && !exemptEnds.has(index)) findings.push(finding)
    }
    if (token === '}' && blocks.length > 1) {
      blocks.pop()
      const [a, b] = block
      if (block.length === 2 && a.zero && b.zero && a.finding.physical !== b.finding.physical) {
        fullBleed.add(a.finding)
        fullBleed.add(b.finding)
      }
    }
  }
  return findings.filter((finding) => !fullBleed.has(finding))
}

export function checkCssRtl({
  rootDir = process.cwd(),
  ratchetPath = 'scripts/css-rtl-ratchet.json',
} = {}) {
  const ratchet = JSON.parse(readFileSync(resolve(rootDir, ratchetPath), 'utf8'))
  const errors = []
  const counts = {}
  const files = readdirSync(join(rootDir, 'src'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.css'))
    .map((entry) => relative(rootDir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort()
  for (const file of files) {
    const findings = scanCssForPhysicalDirections(readFileSync(join(rootDir, file), 'utf8'), file)
    if (findings.length) counts[file] = findings.length
    const limit = ratchet[file] ?? 0
    if (findings.length > limit) {
      errors.push(`${file}: ${findings.length} physical declarations (allowed ${limit}).`)
      for (const { line, physical, logical } of findings) {
        errors.push(`  ${file}:${line} Replace ${physical} with ${logical}.`)
      }
    }
  }
  for (const [file, limit] of Object.entries(ratchet)) {
    if (!Number.isSafeInteger(limit) || limit <= 0) {
      errors.push(`${file}: Expected a positive integer in ${ratchetPath}.`)
    } else if (!counts[file]) {
      errors.push(`${file}: Remove the stale entry from ${ratchetPath}.`)
    } else if (counts[file] < limit) {
      errors.push(`${file}: Lower the count from ${limit} to ${counts[file]} in ${ratchetPath}.`)
    }
  }
  return { counts, errors }
}

if (import.meta.main) {
  const { errors } = checkCssRtl()
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exitCode = 1
  }
}
