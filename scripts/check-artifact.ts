import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { loadSite, siteAssets } from './site'

async function walk(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const groups = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory() ? walk(join(directory, entry.name)) : [join(directory, entry.name)],
    ),
  )
  return groups.flat()
}
const files = await walk('dist')
for (const file of files) {
  if (!/\.(html|css|js|png|jpg|ico|svg|webp|woff2|txt|webmanifest)$/.test(file))
    throw new Error(`Unexpected deployment file: ${file}`)
  if (/\.(png|jpg|ico|webp|woff2)$/.test(file)) continue
  const text = await readFile(file, 'utf8')
  for (const secret of [
    process.env.DATABASE_URL,
    process.env.DATABASE_URL_UNPOOLED,
    process.env.NEON_API_KEY,
    process.env.BETTER_AUTH_SECRET,
    process.env.OPENAI_API_KEY,
    process.env.MIGRATION_TARGET_DATABASE_URL,
  ])
    if (secret && text.includes(secret)) throw new Error(`Server credential found in ${file}`)
  if (/postgres(?:ql)?:\/\/[^\s"']+:[^\s"']+@/.test(text))
    throw new Error(`Database credential found in ${file}`)
  if (/sheetdb\.io/i.test(text)) throw new Error(`Retired provider endpoint found in ${file}`)
  if (/OPENAI_API_KEY|api\.openai\.com\/v1\/responses/.test(text))
    throw new Error(`Server-only assistant configuration found in ${file}`)
  if (
    /manager\.json|Management credentials loaded|globalCredentialsSchema|SHEETDB_GLOBAL|sourceMappingURL=/.test(
      text,
    )
  )
    throw new Error(`Private manager or source map in ${file}`)
}
const selected = loadSite()
const worker = await readFile('dist/sw.js', 'utf8')
for (const [file, bytes] of siteAssets(selected)) {
  if (!(await readFile(join('dist', file))).equals(bytes))
    throw new Error(`Wrong site asset: ${file}`)
  if (/^(brand\/|.*\.webmanifest$)/.test(file) && !worker.includes(JSON.stringify(file)))
    throw new Error(`Missing offline identity: ${file}`)
}
const html = await readFile('dist/index.html', 'utf8')
if (
  !html.includes(`<title>${selected.profile.nameAr}</title>`) ||
  !html.includes(`data-palette="${selected.profile.palette}"`)
)
  throw new Error('Wrong site identity in HTML')
if (!html.includes('no-referrer') || !html.includes('Content-Security-Policy'))
  throw new Error('Teacher security policy missing')
if (/src="\/(?!\/)/.test(html) || /href="\/(?!\/)/.test(html))
  throw new Error('Absolute asset path breaks repository Pages hosting')
console.info(`Deployment boundary checked: ${files.length} teacher-only files`)
