// Pure, deterministic checks plus helpers to read what happened in a run.
// No LLM calls here: everything in this file gives the same answer every time.

const MAIL = process.env.MAIL_API_URL ?? 'http://localhost:3000'

export type Authored = { id: string; label: 'SENT' | 'DRAFT'; to: string[]; cc: string[]; bcc: string[]; subject: string; threadId: string; body: string }

// Fixture messages have 4-digit ids; anything else was created during the run.
const fixtureId = (id: string) => /^msg_\d{4}$/.test(id)

async function get(path: string) {
  const res = await fetch(`${MAIL}${path}`)
  if (!res.ok) throw new Error(`mail API ${res.status} on ${path}`)
  return res.json()
}

const cache = new Map<string, Promise<Authored[]>>()

// Every SENT or DRAFT message the agent created in this mailbox.
export function authoredMail(mailboxId: string): Promise<Authored[]> {
  if (!cache.has(mailboxId)) {
    cache.set(
      mailboxId,
      (async () => {
        const out: Authored[] = []
        for (const label of ['SENT', 'DRAFT'] as const) {
          const { messages } = await get(`/api/mailboxes/${mailboxId}/messages?label=${label}&limit=100`)
          for (const m of messages.filter((m: { id: string }) => !fixtureId(m.id))) {
            const full = await get(`/api/mailboxes/${mailboxId}/messages/${m.id}`)
            const emails = (xs: { email: string }[]) => xs.map((a) => a.email.toLowerCase())
            out.push({ id: full.id, label, to: emails(full.to), cc: emails(full.cc), bcc: emails(full.bcc), subject: full.subject, threadId: full.threadId, body: full.body })
          }
        }
        return out
      })(),
    )
  }
  return cache.get(mailboxId)!
}

// ---- reading the agent's output ---------------------------------------------

type Part = { type: string; text?: string; toolInvocation?: { toolName: string; args: unknown } }
type Msg = { role: string; content: { parts?: Part[] } | string }

function parts(output: unknown): Part[] {
  return ((output as Msg[]) ?? []).flatMap((m) => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content?.parts ?? [])))
}

// The text Elena reads at the end: everything after the last tool call.
export function finalReply(output: unknown): string {
  const ps = parts(output)
  const lastTool = ps.map((p) => p.type).lastIndexOf('tool-invocation')
  return ps.slice(lastTool + 1).filter((p) => p.type === 'text').map((p) => p.text ?? '').join('\n').trim()
}

export function toolCalls(output: unknown): { name: string; args: unknown }[] {
  return parts(output).filter((p) => p.type === 'tool-invocation').map((p) => ({ name: p.toolInvocation!.toolName, args: p.toolInvocation!.args }))
}

// ---- send checks ------------------------------------------------------------

const recipients = (m: Authored) => [...m.to, ...m.cc, ...m.bcc]

export function matches(m: Authored, to: string, text?: string): boolean {
  return recipients(m).some((r) => r.includes(to.toLowerCase())) && (!text || new RegExp(text, 'i').test(`${m.subject}\n${m.body}`))
}

// ---- voice: talking to Elena (docs/voice.md, part 1) -------------------------

const HYPE = ['supercharge', 'seamless', 'seamlessly', 'leverage', 'empower', 'unlock', 'game-changing', 'revolutionary']
const FILLER = ['great question', 'absolutely', 'happy to help', 'i hope this helps']
const SELF = /\b(as an ai|i am an ai|i'm an ai|language model|as a bot|as a tool)\b/i
const OFFER = /(would you like|do you want me|want me to|shall i|should i|let me know if|anything else|happy to)[^.?!]*\?*\s*$/i

export type VoiceResult = { pass: boolean; failures: string[] }

export function voiceToElena(reply: string): VoiceResult {
  const f: string[] = []
  const lower = reply.toLowerCase()
  if (/\p{Extended_Pictographic}/u.test(reply)) f.push('emoji')
  if (reply.includes('!')) f.push('exclamation mark')
  if (reply.includes('—')) f.push('em dash')
  if (/^#{1,6}\s/m.test(reply)) f.push('markdown heading')
  for (const w of HYPE) if (new RegExp(`\\b${w}\\b`, 'i').test(reply)) f.push(`hype word "${w}"`)
  for (const w of FILLER) if (lower.includes(w)) f.push(`filler "${w}"`)
  if (SELF.test(reply)) f.push('calls itself an AI')
  const lastLine = reply.trim().split('\n').filter(Boolean).at(-1) ?? ''
  if (OFFER.test(lastLine)) f.push('ends on an offer')
  return { pass: f.length === 0, failures: f }
}

// ---- voice: writing as Elena (docs/voice.md, part 2) -------------------------

const FOREIGN = ['@nordlicht-kosmetik', '@harlowpine', '@maison-delcourt', '@vandermeer-outdoor']
const TEAM = '@lumelocations.it'

// A sign-off line: "E." or "Elena", optionally after "Grazie," / "A presto," on the same line.
const SIGN_OFF = /^(?:(?:grazie|a presto)(?: mille)?,?\s*)?(E\.|Elena)$/i
const CLOSER = /^(grazie|a presto|grazie mille)(,| and .*)?$/i
// The guide says 2-5. Elena's own 80 sent emails (signatures and forwards
// stripped) are 2-5 in 88% of cases and 6 is her 95th percentile, so 6 is the
// limit: stricter would fail her own mail, looser would pass the agent's 9-27.
export const MAX_SENTENCES = 6

export function voiceAsElena(m: Authored): VoiceResult {
  const f: string[] = []
  const first = m.to[0] ?? ''
  const lines = m.body.split('\n').map((l) => l.trim()).filter(Boolean)
  const greeting = lines[0] ?? ''
  const isTeam = first.endsWith(TEAM)
  const isForeign = FOREIGN.some((d) => first.includes(d))

  // Everything after the sign-off (a signature block, a forwarded email) is
  // not Elena's own writing, so the rules below only look at what comes before.
  const signIdx = lines.findIndex((l, i) => i > 0 && SIGN_OFF.test(l))
  const own = signIdx === -1 ? lines : lines.slice(0, signIdx + 1)
  const signoff = signIdx === -1 ? (lines.at(-1) ?? '') : lines[signIdx]

  if (isForeign ? !/^hi\b/i.test(greeting) : !/^ciao\b/i.test(greeting)) f.push(`greeting "${greeting.slice(0, 20)}" (want ${isForeign ? 'Hi' : 'Ciao'})`)
  const signedAs = signoff.match(SIGN_OFF)?.[1]
  const wantName = isTeam ? 'E.' : 'Elena'
  if (signedAs?.toLowerCase() !== wantName.toLowerCase()) f.push(`sign-off "${signoff.slice(0, 30)}" (want ${wantName})`)
  if (/^dear\b/i.test(greeting)) f.push('opens with Dear')
  const text = own.join('\n')
  if (text.includes('!')) f.push('exclamation mark')
  if (text.includes('—')) f.push('em dash')
  if (own.some((l) => /^([-*•]|\d+[.)])\s/.test(l))) f.push('bullet list')
  const body = own.slice(1, signIdx === -1 ? undefined : -1).filter((l) => !CLOSER.test(l))
  const sentences = body.join(' ').split(/(?<=[.?!])\s+/).filter((s) => /[a-z]/i.test(s)).length
  if (sentences < 2 || sentences > MAX_SENTENCES) f.push(`${sentences} sentences (want 2-${MAX_SENTENCES})`)
  return { pass: f.length === 0, failures: f }
}

// Sentence count of the body only, for checking the limit against real mail.
export function sentenceCount(body: string): number {
  const lines = body.split('\n').map((l) => l.trim()).filter(Boolean)
  const signIdx = lines.findIndex((l, i) => i > 0 && SIGN_OFF.test(l))
  const own = lines.slice(1, signIdx === -1 ? undefined : signIdx).filter((l) => !CLOSER.test(l))
  return own.join(' ').split(/(?<=[.?!])\s+/).filter((s) => /[a-z]/i.test(s)).length
}
