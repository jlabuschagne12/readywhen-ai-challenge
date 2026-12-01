// Compare two saved runs without re-running anything:
//   npm run eval:compare -- evals/runs/before.json evals/runs/after.json
import { readFileSync } from 'node:fs'

import { compare, type Summary } from './report'

const [beforePath, afterPath] = process.argv.slice(2)
if (!beforePath || !afterPath) {
  console.error('usage: npm run eval:compare -- <before run.json> <after run.json>')
  process.exit(2)
}

// Accepts a full run file ({ summary, trials }) or a bare summary (evals/baseline.json).
const load = (p: string): Summary => {
  const json = JSON.parse(readFileSync(p, 'utf8'))
  return json.summary ?? json
}

const pct = (x: number) => `${Math.round(x * 100)}%`
const pts = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(Math.round(x * 100))}`

console.log(`${beforePath} → ${afterPath}`)
for (const d of compare(load(beforePath), load(afterPath))) {
  const verdict = d.verdict === 'no clear change' ? 'no clear change' : d.verdict.toUpperCase()
  console.log(`  ${d.metric.padEnd(12)} ${pct(d.before.rate).padStart(4)} → ${pct(d.after.rate).padEnd(4)}  ${pts(d.change.delta).padStart(4)} pts [${pts(d.change.lo)}, ${pts(d.change.hi)}]  ${verdict}`)
}
