import { execFileSync } from 'node:child_process'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const commit = (ref) => git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}')
const [baseRef = 'origin/main', headRef = 'HEAD', ...peers] = process.argv.slice(2)
const base = commit(baseRef)
const head = commit(headRef)

function prospectiveTree(other) {
  try {
    return git('merge-tree', '--write-tree', '--no-messages', base, other).split('\n')[0]
  } catch (error) {
    if (error.status !== 1) throw error
    return null
  }
}

const tree = prospectiveTree(head)
if (!tree) {
  console.error('Merge conflicts with the base. Resolve before merging.')
  process.exitCode = 1
} else if (tree === git('rev-parse', base + '^{tree}')) {
  console.error('No change to the base tree. Check for an already merged fix.')
  process.exitCode = 1
} else {
  console.log('Expected merge tree:', tree)
  const paths = (sha) =>
    git('diff', '--name-only', '-z', base + '...' + sha)
      .split('\0')
      .filter(Boolean)
  const changed = new Set(paths(head))
  for (const ref of peers) {
    const peer = commit(ref)
    const overlap = paths(peer).filter((path) => changed.has(path))
    if (!overlap.length) continue
    console.warn('Check overlapping edits with', ref, JSON.stringify(overlap))
    if (prospectiveTree(peer) === tree) {
      console.error('Equivalent merge result. Coordinate one owner before proceeding.')
      process.exitCode = 1
    }
  }
}
