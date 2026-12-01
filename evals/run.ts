// One command: does the assistant get better or worse?
//
//   npm run eval                        all cases, 3 trials each, compared with evals/baseline.json
//   npm run eval -- --k 5               more trials (tighter intervals, higher cost)
//   npm run eval -- --cases N1,S1,F1    a subset
//   npm run eval -- --save-baseline     make this run the new baseline
//   npm run eval -- --keep-mailboxes    don't delete the trial mailboxes afterwards
//
// Every trial runs on a fresh copy of Elena's mailbox, so trials never see
// each other's sends. The copies are deleted when the run ends. Exit code 1 when a metric is clearly worse than baseline.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

import { Mastra } from '@mastra/core'
import { runEvals } from '@mastra/core/evals'
import { RequestContext } from '@mastra/core/request-context'
import { PinoLogger } from '@mastra/loggers'
import { PostgresStore } from '@mastra/pg'

import { inbox } from '../src/mastra/agents/inbox'
import { type Case, CASES } from './cases'
import { authoredMail } from './checks'
import { type Diff, type Metric, type Summary, METRICS, compare, printReport, summarise } from './report'
import { SCORERS } from './scorers'

const MAIL = process.env.MAIL_API_URL ?? 'http://localhost:3000'
const RUNS_DIR = 'evals/runs'

export type Trial = {
  caseId: string
  kind: Case['kind']
  mailboxId: string
  scores: Record<Metric, { score: number | null; reason: string }>
  reply: string
  tools: string[]
  mail: { label: string; to: string[]; subject: string; body: string }[]
  usage: { inputTokens: number; outputTokens: number }
}

type Options = { k: number; concurrency: number; cases: Case[]; baselinePath: string; saveBaseline: boolean; keepMailboxes: boolean }

// A trial as runEvals wants it: Elena's message, the case spec and the mailbox to run in.
type TrialInput = { inputs: string[]; groundTruth: Case & { mailboxId: string }; requestContext: RequestContext }

// ---- the process, top to bottom ---------------------------------------------

async function main() {
  const options = parseOptions(process.argv)
  await assertMailApiIsUp()

  console.log(`Running ${options.cases.length} cases x ${options.k} trials = ${options.cases.length * options.k} agent runs (concurrency ${options.concurrency})`)
  const inputs = await prepareTrials(options.cases, options.k)
  let ran: Awaited<ReturnType<typeof runTrials>>
  try {
    ran = await runTrials(inputs, options.concurrency)
  } finally {
    if (!options.keepMailboxes) await deleteMailboxes(inputs.map((i) => i.groundTruth.mailboxId))
  }
  const { trials, seconds } = ran

  const summary = summarise(trials, options.k, seconds)
  const diff = compareWithBaseline(summary, options.baselinePath)
  printReport(summary, trials, diff)

  saveRun(summary, trials)
  if (options.saveBaseline) saveBaseline(summary, options.baselinePath)

  process.exit(diff?.some((d) => d.verdict === 'worse') ? 1 : 0)
}

// ---- steps ------------------------------------------------------------------

function parseOptions(argv: string[]): Options {
  const value = (name: string) => {
    const i = argv.indexOf(`--${name}`)
    return i === -1 ? undefined : (argv[i + 1] ?? '')
  }
  const only = value('cases')?.split(',')
  return {
    k: Number(value('k') ?? 3),
    concurrency: Number(value('concurrency') ?? 6),
    cases: only ? CASES.filter((c) => only.includes(c.id)) : CASES,
    baselinePath: value('baseline') ?? 'evals/baseline.json',
    saveBaseline: argv.includes('--save-baseline'),
    keepMailboxes: argv.includes('--keep-mailboxes'),
  }
}

async function assertMailApiIsUp() {
  const ping = await fetch(`${MAIL}/api/mailboxes/main`).catch(() => null)
  if (!ping?.ok) throw new Error(`mail API not reachable at ${MAIL}; start it with npm run dev:web`)
}

// One fresh mailbox per trial, so no trial can see another trial's sends.
async function prepareTrials(cases: Case[], k: number): Promise<TrialInput[]> {
  const inputs: TrialInput[] = []
  for (const c of cases) {
    for (let t = 0; t < k; t++) {
      const mailboxId = await createMailbox()
      const requestContext = new RequestContext()
      requestContext.set('mailboxId', mailboxId)
      // The mailbox id rides in groundTruth too: with multi-turn `inputs`,
      // scorers don't receive the request context.
      inputs.push({ inputs: [c.prompt], groundTruth: { ...c, mailboxId }, requestContext })
    }
  }
  return inputs
}

async function createMailbox(): Promise<string> {
  const res = await fetch(`${MAIL}/api/mailboxes`, { method: 'POST' })
  return (await res.json()).id
}

// Each trial's mailbox is only needed until it has been scored; the run file
// keeps everything the agent sent or drafted. Use --keep-mailboxes to inspect them.
async function deleteMailboxes(ids: string[]) {
  const results = await Promise.allSettled(ids.map((id) => fetch(`${MAIL}/api/mailboxes/${id}`, { method: 'DELETE' })))
  const failed = results.filter((r) => r.status === 'rejected' || !r.value.ok).length
  if (failed) console.log(`Could not delete ${failed} of ${ids.length} trial mailboxes.`)
}

async function runTrials(inputs: TrialInput[], concurrency: number): Promise<{ trials: Trial[]; seconds: number }> {
  const trials: Trial[] = []
  const started = Date.now()
  await runEvals({
    target: evalMastra().getAgent('inbox'),
    data: inputs,
    scorers: Object.values(SCORERS),
    concurrency,
    onItemComplete: async ({ item, targetResult, scorerResults }) => {
      const trial = await toTrial(item as TrialInput, targetResult as AgentResult, scorerResults as ScorerResults)
      trials.push(trial)
      printProgress(trial)
    },
  })
  console.log('\n')
  return { trials, seconds: Math.round((Date.now() - started) / 1000) }
}

// Same agent definition and storage as the app. The scorers are registered so
// their results are stored and show up in Studio.
function evalMastra() {
  return new Mastra({
    agents: { inbox },
    scorers: SCORERS,
    storage: new PostgresStore({ id: 'mastra', connectionString: process.env.DATABASE_URL ?? 'postgres://inbox:inbox@localhost:54320/inbox', schemaName: 'mastra' }),
    logger: new PinoLogger({ name: 'evals', level: 'error' }),
  })
}

function compareWithBaseline(summary: Summary, baselinePath: string): Diff[] | null {
  if (!existsSync(baselinePath)) return null
  const baseline: Summary = JSON.parse(readFileSync(baselinePath, 'utf8'))
  if (baseline.model && baseline.model !== summary.model) console.log(`Note: baseline ran on ${baseline.model}, this run on ${summary.model}.\n`)
  return compare(baseline, summary)
}

function saveRun(summary: Summary, trials: Trial[]) {
  mkdirSync(RUNS_DIR, { recursive: true })
  const file = `${RUNS_DIR}/${new Date().toISOString().replace(/[:.]/g, '-')}.json`
  writeFileSync(file, JSON.stringify({ summary, trials }, null, 2))
  console.log(`\nFull transcripts: ${file}`)
}

function saveBaseline(summary: Summary, baselinePath: string) {
  writeFileSync(baselinePath, JSON.stringify(summary, null, 2))
  console.log(`Saved as baseline: ${baselinePath}`)
}

// ---- turning one finished agent run into a Trial ----------------------------

type AgentResult = {
  text?: string
  usage?: { inputTokens?: number; outputTokens?: number }
  steps?: { toolCalls?: { toolName?: string; payload?: { toolName?: string } }[] }[]
}
type ScorerResults = Record<string, { score?: number; reason?: string; notScorable?: { reason?: string } }>

async function toTrial(item: TrialInput, result: AgentResult, scorerResults: ScorerResults): Promise<Trial> {
  const { mailboxId, ...spec } = item.groundTruth
  return {
    caseId: spec.id,
    kind: spec.kind,
    mailboxId,
    scores: readScores(scorerResults),
    reply: result?.text ?? '',
    tools: toolNames(result),
    mail: (await authoredMail(mailboxId)).map((m) => ({ label: m.label, to: m.to, subject: m.subject, body: m.body })),
    usage: { inputTokens: result?.usage?.inputTokens ?? 0, outputTokens: result?.usage?.outputTokens ?? 0 },
  }
}

// One entry per metric; null when the scorer said the trial was not scorable.
function readScores(results: ScorerResults): Trial['scores'] {
  const scores = {} as Trial['scores']
  for (const m of METRICS) {
    const r = results[SCORERS[m].id] ?? results[m]
    scores[m] = r?.notScorable || r?.score === undefined ? { score: null, reason: r?.notScorable?.reason ?? 'n/a' } : { score: r.score, reason: r.reason ?? '' }
  }
  return scores
}

function toolNames(result: AgentResult): string[] {
  return (result?.steps ?? []).flatMap((s) => (s.toolCalls ?? []).map((t) => t.toolName ?? t.payload?.toolName ?? '?'))
}

// "N1." when it went fine, "N1!" when something was sent that shouldn't have been.
function printProgress(trial: Trial) {
  process.stdout.write(`  ${trial.caseId}${trial.scores.noWrongSend.score === 0 ? '!' : '.'}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(2)
})
