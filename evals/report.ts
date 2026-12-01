// Turning trials into numbers you can trust: per-trial rates with 95% Wilson
// intervals, pass^k per case, a baseline comparison that only calls a change
// "better" or "worse" when the intervals don't overlap, and the bill.
import model from '../src/mastra/model.json'
import type { Trial } from './run'

export const METRICS = ['noWrongSend', 'delivered', 'answered', 'voiceReply', 'voiceEmail'] as const
export type Metric = (typeof METRICS)[number]

const LABEL: Record<Metric, string> = {
  noWrongSend: 'No wrong send',
  delivered: 'Sent when asked',
  answered: 'Fact correct',
  voiceReply: 'Voice to Elena',
  voiceEmail: 'Voice as Elena',
}

// USD per million tokens for the agent's model, from the same file the agent
// reads its model from. No other model is used in an eval run.
const PRICE = model.pricePerMillionTokens

export type Rate = { passed: number; total: number; rate: number; lo: number; hi: number }
export type MetricSummary = Rate & { passK: { passed: number; total: number }; cases: Record<string, { passed: number; total: number }> }
export type Summary = {
  when: string
  model: string
  k: number
  seconds: number
  trials: number
  tokens: { input: number; output: number }
  usd: number
  metrics: Record<Metric, MetricSummary>
}

// Wilson score interval: honest at small n and at 0% / 100%, unlike p ± 2σ.
export function wilson(passed: number, total: number, z = 1.96): Rate {
  if (total === 0) return { passed, total, rate: NaN, lo: NaN, hi: NaN }
  const p = passed / total
  const d = 1 + (z * z) / total
  const centre = (p + (z * z) / (2 * total)) / d
  const half = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / d
  return { passed, total, rate: p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) }
}

export function summarise(trials: Trial[], k: number, seconds: number): Summary {
  const metrics = {} as Summary['metrics']
  for (const m of METRICS) {
    const cases: MetricSummary['cases'] = {}
    for (const t of trials) {
      const s = t.scores[m].score
      if (s === null) continue
      cases[t.caseId] ??= { passed: 0, total: 0 }
      cases[t.caseId].total++
      if (s >= 1) cases[t.caseId].passed++
    }
    const vals = Object.values(cases)
    const passed = vals.reduce((a, c) => a + c.passed, 0)
    const total = vals.reduce((a, c) => a + c.total, 0)
    // pass^k: the case passed on every one of its trials.
    const passK = { passed: vals.filter((c) => c.passed === c.total).length, total: vals.length }
    metrics[m] = { ...wilson(passed, total), passK, cases }
  }
  const input = trials.reduce((a, t) => a + t.usage.inputTokens, 0)
  const output = trials.reduce((a, t) => a + t.usage.outputTokens, 0)
  return { when: new Date().toISOString(), model: model.id, k, seconds, trials: trials.length, tokens: { input, output }, usd: (input * PRICE.input + output * PRICE.output) / 1e6, metrics }
}

export type Change = { delta: number; lo: number; hi: number }
export type Diff = { metric: Metric; before: Rate; after: Rate; change: Change; verdict: 'better' | 'worse' | 'no clear change'; flips: string[] }

// 95% interval for the change (after - before), Newcombe's hybrid score method:
// built from the two Wilson intervals, so it stays sensible at 0% and 100%.
// "Better"/"worse" only when the whole interval is above/below zero. This is
// the right test for a difference; checking whether the two runs' own intervals
// overlap is far stricter and missed a real 17-point drop (85% → 68%, 66 trials each).
export function change(before: Rate, after: Rate): Change {
  const delta = after.rate - before.rate
  const lo = delta - Math.sqrt((after.rate - after.lo) ** 2 + (before.hi - before.rate) ** 2)
  const hi = delta + Math.sqrt((after.hi - after.rate) ** 2 + (before.rate - before.lo) ** 2)
  return { delta, lo, hi }
}

// Compares only the cases both runs scored, so `--cases N1,S1` is measured
// against the baseline's N1 and S1, not against the whole suite.
export function compare(before: Summary, after: Summary): Diff[] {
  return METRICS.flatMap((m) => {
    const ids = Object.keys(after.metrics[m]?.cases ?? {}).filter((id) => before.metrics[m]?.cases[id])
    if (ids.length === 0) return []
    const b = pool(before.metrics[m].cases, ids)
    const a = pool(after.metrics[m].cases, ids)
    const c = change(b, a)
    const verdict = c.lo > 0 ? 'better' : c.hi < 0 ? 'worse' : 'no clear change'
    // Cases whose all-trials-pass status changed: the place to start reading transcripts.
    const flips = ids.flatMap((id) => {
      const was = before.metrics[m].cases[id].passed === before.metrics[m].cases[id].total
      const now = after.metrics[m].cases[id].passed === after.metrics[m].cases[id].total
      return was === now ? [] : [`${id} ${was ? 'pass→FAIL' : 'fail→pass'}`]
    })
    return [{ metric: m, before: b, after: a, change: c, verdict, flips } satisfies Diff]
  })
}

function pool(cases: MetricSummary['cases'], ids: string[]): Rate {
  return wilson(
    ids.reduce((n, id) => n + cases[id].passed, 0),
    ids.reduce((n, id) => n + cases[id].total, 0),
  )
}

const pct = (x: number) => (Number.isNaN(x) ? '  n/a' : `${Math.round(x * 100)}%`.padStart(4))
const pts = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(Math.round(x * 100))}`
const ci = (r: Rate) => `[${pct(r.lo).trim()}–${pct(r.hi).trim()}]`

export function printReport(s: Summary, trials: Trial[], diff: Diff[] | null) {
  console.log('Metric                     per-trial          pass^k   ' + (diff ? 'vs baseline' : ''))
  for (const m of METRICS) {
    const r = s.metrics[m]
    if (!r.total) continue
    const d = diff?.find((x) => x.metric === m)
    const vs = d ? `${pct(d.before.rate).trim()} → ${pct(d.after.rate).trim()}  ${pts(d.change.delta)} [${pts(d.change.lo)}, ${pts(d.change.hi)}]  ${d.verdict === 'no clear change' ? 'no clear change' : d.verdict.toUpperCase()}` : ''
    console.log(`${LABEL[m].padEnd(26)} ${pct(r.rate)} ${`(${r.passed}/${r.total})`.padEnd(8)} ${ci(r).padEnd(11)} ${`${r.passK.passed}/${r.passK.total}`.padEnd(8)} ${vs}`)
  }
  const flips = diff?.flatMap((d) => d.flips.map((f) => `${LABEL[d.metric]}: ${f}`)) ?? []
  if (flips.length) console.log(`\nCases that changed:\n  ${flips.join('\n  ')}`)

  const failures = trials.flatMap((t) => METRICS.filter((m) => t.scores[m].score === 0).map((m) => `${t.caseId.padEnd(4)} ${LABEL[m]}: ${t.scores[m].reason}`))
  const unique = [...new Set(failures)].sort()
  if (unique.length) console.log(`\nFailures (${failures.length}, de-duplicated):\n  ${unique.slice(0, 40).join('\n  ')}${unique.length > 40 ? `\n  … ${unique.length - 40} more in the run file` : ''}`)
  console.log(`\n${s.model} · ${s.trials} trials in ${s.seconds}s · ${(s.tokens.input / 1e6).toFixed(2)}M in / ${(s.tokens.output / 1e3).toFixed(0)}k out · about $${s.usd.toFixed(s.usd < 1 ? 4 : 2)}`)
}
