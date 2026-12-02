import { writeFile } from 'node:fs/promises'
import { chromium, devices } from 'playwright'
import { preview } from 'vite'
import { courseId, mockSyntheticNotebook } from '../../e2e/syntheticNotebook.ts'

const [baseline, candidate, output] = process.argv.slice(2)
if (!baseline || !candidate || !output) {
  throw new Error('Pass the baseline build, candidate build and JSON report path.')
}

const placeholderNames = new Set(['Mira Haddad', 'Mira Hadad', 'Mira Hadar', 'Mira Hadat'])
const names = [...placeholderNames]
for (let index = 0; index < 476; index++) {
  names.push(
    `${['Youssef', 'Khaled', 'Sami', 'Nour', 'Hala', 'Lina', 'Rami'][index % 7]} ${['Salim', 'Mansour', 'Osman', 'Karim', 'Said'][index % 5]} ${index}`,
  )
}

const queries = ['mir', 'mira hada', 'mira hadab', 'nour salim', 'mansour', 'khaled', 'zzzzz']
const listSelector = '.attendance-table tbody tr'
const model = process.env.ASHBAL_SEARCH_MODEL === 'desktop' ? 'desktop' : 'mobile'
const slowdown = model === 'mobile' ? 4 : 1
const browser = await chromium.launch()

async function sample(directory) {
  const server = await preview({
    mode: 'verification',
    build: { outDir: directory },
    preview: { host: '127.0.0.1', port: 0 },
  })
  try {
    const context = await browser.newContext(model === 'mobile' ? devices['iPhone 13'] : {})
    try {
      const page = await context.newPage()
      await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
      await mockSyntheticNotebook(page, { names })
      const session = await context.newCDPSession(page)
      await session.send('Emulation.setCPUThrottlingRate', { rate: slowdown })
      const { port } = server.httpServer.address()
      const origin = `http://127.0.0.1:${port}/`
      const url = `${origin}?page=app&tab=attendance&course=${courseId}`
      await page.goto(url)
      const search = page.getByRole('searchbox', { name: 'Find a student' })
      const rows = page.locator(listSelector)
      await rows.first().waitFor()

      // Start timing inside the browser and sample after a paint. Equal results need no DOM change.
      const measure = (query) =>
        search.evaluate(
          (input, { query, listSelector }) =>
            new Promise((resolve) => {
              const start = performance.now()
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(
                input,
                query,
              )
              input.dispatchEvent(new Event('input', { bubbles: true }))
              requestAnimationFrame(() => {
                requestAnimationFrame(() =>
                  resolve({
                    query,
                    state: new URLSearchParams(location.search).get('q'),
                    count: document.querySelectorAll(listSelector).length,
                    ms: performance.now() - start,
                  }),
                )
              })
            }),
          { query, listSelector },
        )

      await measure('mira hada')
      const timings = []
      for (let repeat = 0; repeat < 3; repeat++) {
        for (const query of queries) timings.push(await measure(query))
      }
      if (timings.some(({ query, state }) => query !== state)) {
        throw new Error('The rendered query did not reach the notebook URL')
      }

      const order = () =>
        rows.getByRole('button').evaluateAll(
          (buttons, choices) => {
            return buttons
              .map((button) => button.textContent.trim())
              .filter((name) => choices.includes(name))
          },
          [...placeholderNames],
        )
      const learningQuery = 'mira'
      await measure(learningQuery)
      const before = await order()
      const selected = before[3]
      if (!selected) throw new Error('Expected four ambiguous matches')
      await rows.getByRole('button', { name: selected, exact: true }).click()
      await page.getByRole('heading', { name: 'Student information' }).waitFor()
      await page.goto(`${url}&q=${encodeURIComponent(learningQuery)}`)
      await rows.first().waitFor()
      const after = await order()
      if (after.length !== before.length) throw new Error('The same query changed its recall')
      return {
        timings,
        initialRank: before.indexOf(selected) + 1,
        returnRank: after.indexOf(selected) + 1,
      }
    } finally {
      await context.close()
    }
  } finally {
    await server.close()
  }
}

function percentile(samples, ratio) {
  const values = samples.flatMap(({ timings }) => timings.map(({ ms }) => ms)).sort((a, b) => a - b)
  return Math.round(values[Math.ceil(values.length * ratio) - 1] * 10) / 10
}

try {
  const samples = { baseline: [], candidate: [] }
  for (const label of ['baseline', 'candidate', 'candidate', 'baseline']) {
    samples[label].push(await sample(label === 'baseline' ? baseline : candidate))
  }
  const summaries = Object.fromEntries(
    Object.entries(samples).map(([label, trials]) => [
      label,
      {
        p50Ms: percentile(trials, 0.5),
        p95Ms: percentile(trials, 0.95),
        initialRanks: trials.map(({ initialRank }) => initialRank),
        returnRanks: trials.map(({ returnRank }) => returnRank),
      },
    ]),
  )
  await writeFile(
    output,
    JSON.stringify({ roster: names.length, model, slowdown, summaries, samples }, null, 2),
  )
  console.log(summaries)
} finally {
  await browser.close()
}
