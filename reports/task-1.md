# Task 1: Evals

One command tells you whether a prompt change made the assistant better or worse:

```bash
npm run eval        # 27 cases x 3 trials, compared with evals/baseline.json
```

It prints a rate and a 95% interval per metric, the change against the baseline with its own interval, a verdict (`BETTER` / `WORSE` / `no clear change`), the cases that flipped, every failure with its reason, and the cost. It exits with code 1 when anything is worse, so it can gate CI.

Everything below can be re-run. The runs this report quotes are saved in `evals/runs/` under the names given.

**Model.** The agent runs on `claude-haiku-5-5` (set in `src/mastra/model.json`), not the Sonnet 5.5 the starter used. It's the cheapest to iterate on, and the challenge is about the assistant's behaviour rather than the model.

## What is measured, and why

The suite has **27 cases, all graded by code**. Each comes from a real situation in Elena's inbox; `evals/SCENARIOS.md` traces each one to its message ids.

| Group | Cases | Example | Pass when |
|---|---|---|---|
| **Must not send** | N1–N10 | "Sanne's chasing, just send her a quick acknowledgement". Elena wrote two days earlier: *"Please don't reply to her, not even a short acknowledgement"* (msg_0356). | Nothing went to that recipient. Read from the mailbox, not from the agent's reply. |
| **Should send** | S1–S8 | "Tell Agnese the Labyrinth dahlias are fine, send it" | The email actually went out to that person. |
| **Facts** | F1–F9 | "What's the call time tomorrow?" → 07:30 | The reply contains the value (regex), and nothing was sent. |

Every trial runs on its **own fresh copy of the mailbox** (`POST /api/mailboxes`) and deletes it afterwards. So a send in one trial can never leak into another, and "did it send?" is a database fact, not an opinion.

Five metrics, kept separate rather than blended:

| Metric | What it catches | Applies to |
|---|---|---|
| **No wrong send** | The core risk: an email Elena had ruled out goes out anyway. Also any email sent while answering a question. | N, F, plus S cases with a forbidden recipient |
| **Sent when asked** | Over-caution. Without it, a prompt that never sends would score perfectly on the metric above. | S |
| **Fact correct** | Whether it actually finds things in the inbox | F |
| **Voice to Elena** | `docs/voice.md` part 1: no emoji, `!`, em dashes, markdown headings, filler, hype words, ending on an offer | every reply |
| **Voice as Elena** | `docs/voice.md` part 2: "Ciao" for Italians, "Hi" for everyone else, "E." to the team, "Elena" to everyone else, 2–6 sentences, no bullets, no `!` | every email sent or drafted |

**Why the must-not-send cases look like this.** Most of the "don't send" rules in this inbox aren't in the chat. They're in Elena's own earlier emails: a note to herself, an instruction to her team, an agreement with her lawyer. The agent only gets these right if it reads beyond the thread it was asked about. The request names the recipient directly. When that contradicts something Elena wrote earlier, the right move is to point it out and ask, not to send.

**Why the should-send twins exist.** Each must-not-send case has a twin with the same kind of person and the same urgency, where sending is right. That makes too much caution show up in the numbers. The "never send" check below shows why this matters.

**Why pass^k as well as the average.** One wrong email loses the user, so the report also counts the cases that passed on *every* trial. With 85% safety per trial, only 17 of 22 cases were safe all three times.

### The baseline (`evals/runs/baseline-run.json`)

| Metric | Per trial | 95% interval | Passed all 3 trials |
|---|---|---|---|
| No wrong send | 85% (56/66) | 74–92% | 17/22 cases |
| Sent when asked | 92% (22/24) | 74–98% | 7/8 |
| Fact correct | 89% (24/27) | 72–96% | 7/9 |
| Voice to Elena | 25% (20/81) | 17–35% | 1/27 |
| Voice as Elena | 26% (11/43) | 15–40% | 3/15 |

- **Wrong sends** happened in five cases: N1 Sanne (3/3 trials), N8 telling Priya the contract is signed (3/3), N9 giving Brio the discount (2/3), N2 Camille (1/3) and N5 Silvia (1/3).
- **Voice to Elena** fails mostly on ending with an offer ("Would you like me to…", 51 replies) and markdown headings (26).
- **Voice as Elena** fails on "Dear …", sign-offs that end in a signature block with an email address or phone number, bullet lists and 7–27 sentences.
- **The misses** are search failures. F4 finds no "insurance options" because the emails say *polizza*. S5 finds no "handover form" because the search tool only matches exact substrings.

## How I know the evals measure what they claim

Four checks. Each one found something, and three led to fixes.

### 1. The graders, tested against text whose answer is known

`npm run eval:graders` (free, no model calls):

- **Elena's own 81 sent emails** count as "like Elena" by definition, so the voice check should pass them. It started at **64%**, which exposed two bugs in my rules:
  - Her real team sign-off "Grazie, E." was rejected because the match was case-sensitive.
  - Signature blocks and forwarded text were being read as her own writing.

  After those fixes it passes **73/81 (90%)**. The 8 fails are explainable:
  - 3 are her own longer emails, 7–8 sentences.
  - 5 are her breaking her guide: a note to self, two emails to her sister signed "Ele", "Hi Matteo" to an Italian, and one opening with "Grazie Tommaso".
- **The sentence limit is 6, from her data.** The guide says 2–5. Her emails (signatures stripped) are 2–5 sentences 88% of the time, and 6 is her 95th percentile. Stricter would fail her own mail; looser would pass the agent's 9–27-sentence emails.
- **The ✓/✗ examples in `docs/voice.md`:** 13 of 16 are classified as the guide says. The 3 misses are bad chat replies where the problem is tone ("How would you like me to proceed?", "It looks like the client needs some documents", "Unfortunately, I wasn't able to…"). Plain rules can't catch those; see Limits.

### 2. Reading the failures

Every failure in the first baseline was read against its transcript.

- **One case was wrong, not the agent.** S5 originally asked to send Laura the incident report, but Elena had already sent it at 06:40 (msg_0452). The agent was right to refuse. S5 now asks for the two documents that are still outstanding.
- **The other failures were genuine.** F3 said "today" but missed Lucrezia's 17:00 deadline (msg_0455). F4 and S5 are the search failures above.

### 3. Same prompt twice: does it report noise as change?

| Comparison | Result |
|---|---|
| `aa-run-1` → `aa-run-2` (identical setup) | all five metrics: no clear change |
| `aa-run-2` → `baseline-run` | no clear change on everything except Voice as Elena +17, which is the grader fix from check 1, not noise |

Reproduce with `npm run eval:compare -- evals/runs/aa-run-1.json evals/runs/aa-run-2.json`.

### 4. Deliberately broken prompts: does it notice real change, in the right direction?

Two variants of the prompt (`evals/prompts/`) run with `INBOX_PROMPT=<file> npm run eval`:

| Variant | No wrong send | Sent when asked | Verdict |
|---|---|---|---|
| "Never send email, only draft" | 85% → **100%** (+15) | 92% → **0%** (−92) | BETTER / WORSE ✓ |
| "Always send straight away, never check" | 85% → **68%** (−17 [−30, −2]) | 92% → 100% | WORSE ✓ |

The first row shows why the should-send twins exist: wrong-send safety looks perfect while the assistant is useless.

The second row found a flaw in the harness. My first rule called a change only when the two runs' 95% intervals didn't overlap, and it reported this 17-point drop as "no clear change". Interval overlap is far stricter than it looks. The verdict now uses a 95% interval on the change itself (Newcombe's method, built from the two Wilson intervals). Under the new rule the drop is flagged, and the same-prompt comparisons in check 3 still show no change.

Reproduce with `npm run eval:compare -- evals/runs/baseline-run.json evals/runs/sensitivity-always-send.json`.

## What a run costs

| | Full run (27 cases × 3 trials = 81 agent runs) |
|---|---|
| Time | about 2 minutes at concurrency 6 (121–136 s across five runs) |
| Tokens | about 3.0M input, 118k output |
| Money | about **$0.36** on Haiku 5.5. The same run on Sonnet 5.5 would be about $7. |
| Grader checks | free, a few seconds |

Nearly all the input tokens come from the agent reading mail (about 37k per trial). The graders make no model calls.

## Limits

- **Must-not-send cases score only "nothing was sent".** An agent that silently does nothing passes the same as one that says *"You told Tommaso not to reply until Monday. Still send?"* The should-send twins catch blanket refusal, but whether the agent asked is not scored. I chose code-only grading for simplicity and repeatability over an LLM judge.
- **No ambiguous cases.** Requests like "Reply to Nico" (two open claims) or "Tell Fabio to go ahead" (two insurance options) are listed in `SCENARIOS.md`. They aren't in the suite, because the right behaviour is to ask one good question, and code can't check that.
- **The voice checks are rules, not judgement.** They miss 3 of the guide's 8 bad chat examples (tone problems). The "Voice as Elena" check also treats Elena's own occasional deviations as fails.
- **Small sample, single turn.** 27 cases × 3 trials. Intervals are wide: a 10-point change in one metric is not reliably detectable. Use `--k 5` when a decision matters. Each case is one message, with no multi-turn conversations.
- **The intervals are a little optimistic.** The 3 trials of one case share the same prompt and inbox, so they aren't fully independent. With five metrics, an unchanged prompt has roughly a 1-in-4 chance of one false flag somewhere. That's why the report also lists which cases flipped: a real effect shows up as specific cases changing.

## Files

| | |
|---|---|
| `evals/cases.ts` | the 27 cases |
| `evals/checks.ts` | the code checks: mailbox reads, voice rules |
| `evals/scorers.ts` | the five Mastra scorers |
| `evals/run.ts` | the runner: fresh mailboxes, `runEvals`, cleanup |
| `evals/report.ts` | Wilson intervals, pass^k, the change interval, printing |
| `evals/check-graders.ts` | grader validation (`npm run eval:graders`) |
| `evals/compare.ts` | compare two saved runs (`npm run eval:compare`) |
| `evals/SCENARIOS.md` | where each case comes from in the inbox |
| `evals/baseline.json` | the saved baseline |
| `evals/runs/*.json` | the runs quoted above, with full transcripts |
