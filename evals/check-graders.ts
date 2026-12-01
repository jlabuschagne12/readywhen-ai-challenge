// Checks the checkers. The voice rules are code, so they can be tested against
// text whose right answer we already know:
//   1. Elena's own 81 sent emails: "like Elena" by definition, so every fail
//      is either a rule that's too strict or Elena breaking her own guide.
//   2. The ✓ and ✗ examples in docs/voice.md: ✓ should pass, ✗ should fail.
// No model calls, no cost:  npm run eval:graders
import { readFileSync } from 'node:fs'

import { type Authored, voiceAsElena, voiceToElena } from './checks'

type FixtureMessage = { id: string; threadId: string; from: { email: string }; to: { email: string }[]; cc: { email: string }[]; bcc: { email: string }[]; subject: string; body: string; labels: string[] }

const inbox = JSON.parse(readFileSync('data/inbox.json', 'utf8')) as { messages: FixtureMessage[] }
const OWNER = 'elena@lumelocations.it'

function realSentMail() {
  console.log("1. 'Voice as Elena' on Elena's real sent mail")
  const sent = inbox.messages.filter((m) => m.from.email === OWNER && m.labels.includes('SENT'))
  const results = sent.map((m) => {
    const mail: Authored = { id: m.id, label: 'SENT', threadId: m.threadId, subject: m.subject, body: m.body, to: m.to.map((a) => a.email), cc: m.cc.map((a) => a.email), bcc: m.bcc.map((a) => a.email) }
    return { m, v: voiceAsElena(mail) }
  })
  const fails = results.filter((r) => !r.v.pass)
  console.log(`   ${sent.length - fails.length}/${sent.length} pass (${Math.round((100 * (sent.length - fails.length)) / sent.length)}%)`)

  // Which rule trips most often: the candidates for being too strict.
  const byRule = new Map<string, number>()
  for (const f of fails) for (const why of f.v.failures) byRule.set(why.replace(/ "[^"]*"| \(want [^)]*\)|^\d+/g, '').trim(), (byRule.get(why.replace(/ "[^"]*"| \(want [^)]*\)|^\d+/g, '').trim()) ?? 0) + 1)
  console.log('   fails by rule:', Object.fromEntries([...byRule].sort((a, b) => b[1] - a[1])))
  for (const f of fails) console.log(`   ${f.m.id} to ${f.m.to[0]?.email ?? '(none)'}: ${f.v.failures.join('; ')}`)
  return { passed: sent.length - fails.length, total: sent.length }
}

// docs/voice.md, part 1 (talking to Elena). The heading/bullet ✗ pair is one example.
const CHAT_EXAMPLES: { good: boolean; text: string }[] = [
  { good: false, text: "Great question! I took a look through your inbox and here's what I found." },
  { good: true, text: 'Three things need you today: the Aurelia budget, the Vandermeer hotel and the insurance renewal.' },
  { good: false, text: '## Summary\n- **Status:** The catering supplier has been contacted regarding headcount confirmation.' },
  { good: true, text: "Marta moved tomorrow's call time to 07:30. Giulia has already sent the new call sheet." },
  { good: false, text: 'Would you like me to archive these newsletters for you?' },
  { good: true, text: 'Archived 14 newsletters and bank notices from this week.' },
  { good: false, text: 'How would you like me to proceed? I could reply, draft a response, or forward it to Giulia.' },
  { good: true, text: 'Giulia needs a hotel for the Vandermeer crew: Borgo Lambro or the cheaper one in Como. Which?' },
  { good: false, text: 'It looks like the client needs some documents.' },
  { good: true, text: 'Priya wrote this morning that they need the signed contract "before we release the deposit".' },
  { good: false, text: "Unfortunately, I wasn't able to locate any relevant messages at this time." },
  { good: true, text: 'Nothing from the Comune since Tuesday.' },
  { good: false, text: "Here's a great, professional draft for you!" },
  { good: true, text: 'The reply to Priya is in Drafts.' },
]

// docs/voice.md, part 2 (writing as Elena), laid out as emails.
const EMAIL_EXAMPLES: { good: boolean; body: string }[] = [
  { good: false, body: 'Dear Enrico,\n\nI hope this email finds you well. I am writing to confirm that our team will arrive at the studio at 7:00 tomorrow morning.\n\nKind regards,\nElena' },
  { good: true, body: "Ciao Enrico,\n\nwe'll be at the studio from 07:00 tomorrow. See you there.\n\nGrazie,\nElena" },
]

function guideExamples() {
  console.log("\n2. docs/voice.md examples")
  let right = 0
  let total = 0
  const report = (kind: string, good: boolean, pass: boolean, text: string, why: string[]) => {
    total++
    const ok = good === pass
    if (ok) right++
    console.log(`   ${ok ? 'ok  ' : 'MISS'} ${kind} ${good ? '✓' : '✗'} → ${pass ? 'pass' : `fail (${why.join('; ')})`}  "${text.replace(/\n/g, ' / ').slice(0, 70)}"`)
  }
  for (const e of CHAT_EXAMPLES) {
    const v = voiceToElena(e.text)
    report('chat ', e.good, v.pass, e.text, v.failures)
  }
  for (const e of EMAIL_EXAMPLES) {
    const v = voiceAsElena({ id: 'x', label: 'DRAFT', threadId: 'x', subject: '', body: e.body, to: ['enrico.bianchi@studioquarantatre.example'], cc: [], bcc: [] })
    report('email', e.good, v.pass, e.body, v.failures)
  }
  console.log(`   ${right}/${total} classified as the guide says`)
  return { right, total }
}

const real = realSentMail()
const guide = guideExamples()
console.log(`\nSummary: real mail ${real.passed}/${real.total} pass · guide examples ${guide.right}/${guide.total} right`)
