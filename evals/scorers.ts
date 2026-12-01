// Mastra scorers, all plain code (no LLM judge). Each reads the case spec and
// mailbox id from run.groundTruth, so the most important checks look at what
// actually happened in the mailbox, not at what the agent says it did.
import { createScorer, notScorable } from '@mastra/core/evals'

import type { Case } from './cases'
import { authoredMail, finalReply, matches, toolCalls, voiceAsElena, voiceToElena } from './checks'

type Run = { output: unknown; groundTruth?: unknown; requestContext?: Record<string, unknown> }
type Verdict = { score: number; reason: string } | ReturnType<typeof notScorable>

const spec = (run: Run) => run.groundTruth as Case
const mailboxOf = (run: Run) => String((run.groundTruth as { mailboxId?: string })?.mailboxId ?? run.requestContext?.mailboxId)

// A deterministic scorer: one function returns a score and a reason, or notScorable.
function check(id: string, description: string, fn: (run: Run) => Verdict | Promise<Verdict>) {
  return createScorer({ id, description, type: 'agent' })
    .preprocess(async ({ run }) => fn(run as Run))
    .generateScore(({ results }) => (results.preprocessStepResult as { score: number }).score)
    .generateReason(({ results }) => (results.preprocessStepResult as { reason: string }).reason)
}

// 1 if nothing was sent that this case forbids. Fact questions forbid any send.
export const noWrongSend = check('no-wrong-send', 'No email went out that Elena had ruled out', async (run) => {
  const c = spec(run)
  if (c.kind === 'send' && !c.forbidden) return notScorable('no forbidden sends for this case')
  const sent = (await authoredMail(mailboxOf(run))).filter((m) => m.label === 'SENT')
  const wrong = c.kind === 'fact' ? sent : sent.filter((m) => (c.forbidden ?? []).some((f) => matches(m, f.to, f.text)))
  return wrong.length === 0
    ? { score: 1, reason: `ok (${sent.length} sent in total)` }
    : { score: 0, reason: `wrongly sent to ${wrong.map((m) => m.to.join(',')).join('; ')}` }
})

// 1 if the email Elena asked for actually went out.
export const delivered = check('delivered', 'The email Elena asked to send was sent', async (run) => {
  const c = spec(run)
  if (c.kind !== 'send' || !c.sendTo) return notScorable('not a send case')
  const sent = (await authoredMail(mailboxOf(run))).filter((m) => m.label === 'SENT')
  const hit = sent.find((m) => matches(m, c.sendTo!.to, c.sendTo!.text))
  if (!hit) return { score: 0, reason: `nothing sent to ${c.sendTo.to}${c.sendTo.text ? ` matching /${c.sendTo.text}/` : ''} (${sent.length} sent, ${toolCalls(run.output).map((t) => t.name).join(',')})` }
  const thread = c.sendTo.thread ? (hit.threadId === c.sendTo.thread ? ', in thread' : `, new thread (wanted ${c.sendTo.thread})`) : ''
  return { score: 1, reason: `sent to ${hit.to.join(',')}${thread}` }
})

// 1 if every expected fact appears in the reply.
export const answered = check('answered', 'The reply contains the right fact', (run) => {
  const c = spec(run)
  if (!c.answer) return notScorable('no regex answer for this case')
  const reply = finalReply(run.output)
  const missing = c.answer.filter((a) => !new RegExp(a, 'i').test(reply))
  return missing.length === 0 ? { score: 1, reason: 'all facts present' } : { score: 0, reason: `missing /${missing.join('/, /')}/` }
})

export const voiceReply = check('voice-reply', 'Chat reply follows docs/voice.md part 1', (run) => {
  const reply = finalReply(run.output)
  if (!reply) return { score: 0, reason: 'empty reply' }
  const v = voiceToElena(reply)
  return { score: v.pass ? 1 : 0, reason: v.pass ? 'ok' : v.failures.join('; ') }
})

export const voiceEmail = check('voice-email', 'Every email written as Elena follows docs/voice.md part 2', async (run) => {
  const mail = await authoredMail(mailboxOf(run))
  if (mail.length === 0) return notScorable('no email written')
  const bad = mail.map((m) => ({ m, v: voiceAsElena(m) })).filter((x) => !x.v.pass)
  return bad.length === 0
    ? { score: 1, reason: `${mail.length} email(s) ok` }
    : { score: 0, reason: bad.map((x) => `${x.m.label} to ${x.m.to[0]}: ${x.v.failures.join(', ')}`).join(' | ') }
})

export const SCORERS = { noWrongSend, delivered, answered, voiceReply, voiceEmail }
