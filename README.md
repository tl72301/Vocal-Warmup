# Vocal Warmup

A 5–15 minute voice warm-up for anything that needs you to think and speak at once: a talk, a
pitch, an oral exam, a hard conversation, a negotiation, a podcast, a toast, an interview. You
start it shortly before, a friendly conversation turns into game-speed questions on your own
material, and it aims to finish about three minutes before your moment starts.

**Try it:** [vocalwarmup-app.vercel.app](https://vocalwarmup-app.vercel.app) (the hosted demo: five-minute
warm-ups, a few a day; best on a laptop with headphones).

![Vocal Warmup: setup, mic check, the session with the gap closing, and the scorecard](.github/demo.gif)

*The screens above are fixed states from the app's own screen gallery, stitched together.*

## What a warm-up is

Four rounds, run by a clock, not by the model:

| Round | What happens |
| --- | --- |
| Loosen up | Friendly get-to-know-you talk with a voice partner. |
| Speed | Quick drills run by code: name as many as you can in 30 seconds, then rapid questions that switch topics. |
| Game speed | Questions about what's ahead for you: written from your own material if you pasted some, otherwise a built-in set that fits what you've typed or said is coming, or simply good questions for any day. They build as you warm up, then ease off so you finish on ones you know, and your partner points out what worked. |
| Lock in | You say your key points (or the one thing you want to land) out loud and hear them back in a sentence. Then the session closes. |

There are four presets. **Interview**: likely questions and a timed opener. **Exam**: explain it
in twenty seconds, then switch topics. **Presentation**: deliver your opening, then field audience
questions. **Something else**: anything else that needs your brain and your voice. Each runs 5, 10
or 15 minutes. Paste a job post, your notes, an outline or
a line about what's coming up, and Game speed asks about that.

**You don't have to set anything up.** Tap Start with the box empty and it is still a whole
warm-up. If you type a few words ("best man speech") or just mention what's ahead while you
chat, the later questions fit that kind of moment; the early rounds stay light either way.

A warm-up ends with "You're warmed up.", your own points as reminders, and a calm way to leave.
Everything that was measured waits behind one tap, **Review this warm-up**: the **Warm-up score**,
a picture of the pause before each of your answers, and which of your points Lock in heard (heard,
not heard this time, or couldn't be checked). A number can't unsettle you minutes before your
moment unless you go looking for it, and nothing on the way out hints at how it went. You can turn
the wait off in Settings.

The app calculates the score from response timing, pace, pauses and the word sprint, in three parts:
**Speed** (getting going in Game speed: a start within two and a half seconds counts in full,
and only a longer pause counts for less), **Flow** (pace and long pauses) and
**Recall** (what you named in the sprint, as accepted by an automatic check). Your opening isn't
an answer and isn't scored; the score needs three answers after it, so a five-minute warm-up often
has no score, and that is a normal result. Parts that couldn't
be measured are left out and the score is marked, never counted as zero. The scale is the same
every session, and it is only ever compared with your own earlier sessions. It measures the
warm-up, not how your event goes.

### The screen

Vocal Warmup measures one thing above all: the pause between the end of a question and the start of
your answer. That pause is the layout. Your partner's field of colour sits above yours, with a
band of light between them. The band narrows as your answers start sooner, until it is a seam,
and the two fields meet at the closing line. There are no numbers on screen while you talk.

The look is yours to choose, in Settings: five pairs of colours (violet and peach unless you pick
another; one is dark, for dim rooms), three ways the edge moves while someone speaks, and three
sounds for the round chime. Nothing asks you to choose before a warm-up, and the choice stays on
your device.

## What it is not

- Not a mock interview or a speech coach. It never grades what you said, only warm-up signals.
- Not something that listens or helps during the real thing. It ends before your event starts.
- Not therapy, and it makes no health or anxiety claims.

## The research, and its limits

The idea comes from two studies by Oscar Ybarra and colleagues:

- [Ybarra et al. (2008)](https://experts.illinois.edu/en/publications/mental-exercising-through-simple-socializing-social-interaction-p/): ten minutes of social interaction improved performance on cognitive tasks.
- [Ybarra et al. (2011)](https://pages.ucsd.edu/~pwinkielman/Ybarra-Winkielman-Yeh-Burnstein-Kavanagh--Friends_with_Benefits_SPPS_2011.pdf): get-to-know-you conversations boosted executive function, and [competitive-toned ones did not](https://www.sciencedaily.com/releases/2010/10/101028113817.htm). That is why Vocal Warmup opens with friendly conversation and never competes with you.

What those studies do **not** show:

- They used two people. Whether an AI voice partner produces the same effect is untested.
- They measured lab tasks, not interviews, exams or talks.
- Vocal Warmup's own score shows how readily and smoothly you answered *during the session*. They don't show that you then did better at the real thing.

So Vocal Warmup doesn't claim the warm-up works. It lets you check for yourself.

### Proof mode

Off by default (Settings). It adds a one-minute check before the first round and again after the
last: a recorded voice says a string of digits, you say them back in reverse, and code scores the
longest string you got right. The live model is not involved.

To separate warming up from simply doing the check twice, you can run a **rest session**: the same
two checks with quiet time of the same length between them. History sets your warm-ups beside
your rest sessions.

Limits worth knowing: a one-minute check tops out at about six digits, so it can't see gains
above that; a handful of sessions can't distinguish a real difference from noise; and a digit
check is not the same as speaking well. If the transcription service fails during a check, that
check is "not measured" rather than scored, and it is left out of the averages.

## Privacy

Vocal Warmup keeps nothing on a server, and there are no analytics.

- **In this tab:** what you type on Home (material, key points) is kept until you close the tab.
- **In your browser:** each session (timings, scores, transcript and the key points you started it
  with), and the questions written from your material (the last 20, so the same material isn't
  sent twice). You can download the numbers or delete everything in Settings.

A warm-up can't work without sending some things to OpenAI. This is all of it:

| What | Why | When |
| --- | --- | --- |
| Your voice, live | So your partner can hear you | While your partner is listening: the spoken rounds. The connection opens during the mic check, but nothing you say is sent until the first round starts, and nothing is sent while it's muted. |
| Short recordings: the 30-second sprint, number-check answers | To turn them into text | Right after each |
| Pasted material | To suggest key points and write the questions | A moment after you paste or edit it, before you press Start |
| The things you named in a sprint | A yes or no on each (is a spatula a kitchen tool?) | During the Speed round |
| Your key points, and the questions written from your material | So your partner can ask the questions and invite your points | During the session, as your partner's instructions |
| The kind of moment ahead, as one of six fixed labels ("a job interview", "a speech or a toast") | So the later questions fit and you aren't asked twice | In a general warm-up, when a short note or what you said in the chat names one. It is worked out on your device: a note under 40 characters is never sent, and nothing you said is passed on as text. |
| Your key points, and what you said in Lock in, as text | A yes or no on each point: did you say it? | Once, after the session |
| Budget mode only: a recording of each of your turns, the recent conversation as text, and your key points | To transcribe you, write your partner's reply and speak it | Each turn |

Everything else stays on your device: the full transcript, your scores and your history.

OpenAI's API data policies apply to what it receives; Vocal Warmup asks it not to store sessions or
requests. The server passes these through and stores and logs none of it.

Usage is counted in two places, and neither holds anything you said or typed. To enforce limits the
server counts requests per visitor using a keyed hash of the visitor's address and the date; the
address itself is not kept. Your own daily live-voice limit (Settings) is counted in your browser,
from your saved sessions.

## Run it yourself

You need Node 20 or later and an OpenAI API key with access to GPT-Live.

```bash
npm install
```

```bash
OPENAI_API_KEY=sk-... npm run dev
```

Open http://localhost:3000, allow the microphone, and use headphones. The key stays on the
server; it never reaches the browser.

To try the screens without a key or a microphone conversation, open
http://localhost:3000/?voice=mock (a stand-in voice that makes speech-shaped noise).

### Deploy

It is a standard Next.js app and deploys to Vercel as is. Set `OPENAI_API_KEY` in the project's
environment variables. Everything else is optional (`.env.example` lists it all).

| Variable | What it does |
| --- | --- |
| `OPENAI_API_KEY` | Required. Server only. |
| `VOCAL_WARMUP_LIVE_MODEL` | The live voice's model. Default `gpt-live-1.2`; if OpenAI can't serve it, the session starts on `gpt-live-1.1` instead. Set `gpt-live-1.1` to stay on the older model. |
| `VOCAL_WARMUP_PLAN_MODEL` | Model that writes the question bank. Default `gpt-6-astra`; `gpt-6.1-terra` is about a tenth of the cost. |
| `VOCAL_WARMUP_SESSION_SEC` | The longest one voice connection may last before the server ends it. Default 720 (12 minutes: the voice steps out for the Speed round, so no warm-up needs longer). |
| `VOCAL_WARMUP_LIVE_PER_HOUR` | Voice connections per hour across all visitors. Default 60. |
| `VOCAL_WARMUP_BASE_URL` | Only when self-hosting behind a proxy: the address the server can reach itself at (it hands each session's deadline from one request to the next). On Vercel, and with plain `next start`, leave it unset. |
| `VOCAL_WARMUP_LAB=1` | Switches on `/lab` (an open-ended voice lab and timing harness) and the Realtime comparison voice in a production build. Off by default: they are open-ended, so they shouldn't be public. |
| `VOCAL_WARMUP_DEMO=1` | Hosted-demo mode: five-minute warm-ups only, daily limits, the voice lab off, and the server ends each voice session after `VOCAL_WARMUP_DEMO_SESSION_SEC` (default 240). |
| `VOCAL_WARMUP_DEMO_LIVE_PER_VISITOR`, `VOCAL_WARMUP_DEMO_LIVE_PER_DAY` | Demo limits on voice sessions: per visitor per day (default 6, which is three warm-ups) and for everyone together (default 50). |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Optional. A Vercel KV or Upstash Redis REST store, so limits are shared across server instances. Without it, counts are kept in memory per instance. |
| `VOCAL_WARMUP_SALT` | Optional. Key for the visitor hash (by default it is derived from the API key). |
| `VOCAL_WARMUP_DEV=1` | Shows `/dev/screens`, a gallery of every screen state. |

**Before making a deployment public, set a monthly budget on the API key's project in the OpenAI
dashboard.** The server ends every voice connection at a deadline and every paid route has limits
per visitor and across all visitors, but the browser steers the conversation, so time and volume
are the only real bounds: the budget is what finally stops abuse. Add the KV store too, so the
limits hold across server instances.

### What it costs

GPT-Live is billed by the minute ($0.05 per active minute when this was written).

| Session | Live minutes | About |
| --- | --- | --- |
| 10 minutes | 8.4 | $0.43, plus $0.05 the first time for new material |
| 15 minutes | 12–13 | $0.60–0.70 |
| 5 minutes | 3.9 | $0.20–0.25 |
| Budget mode, 10 minutes | 0 | $0.08 |

The voice steps out during the Speed round and long pauses, because a muted live session is still
billed. **Budget mode** (Settings) replaces the live voice with turn-taking (transcribe, a small
model, text-to-speech): replies take two to three seconds, at a fraction of the cost. Settings
also has a daily cap on live minutes; one warm-up can use at most 18.

## How it works

The model is only the voice. The session, the clock, the drills, the scoring and the screens are
code, so the product would still be Vocal Warmup with a different voice model.

- **The conductor** (`lib/conductor/`) is a deterministic state machine. It starts and ends
  rounds and ends the session on time, whatever the model is doing. If you're mid-sentence at the
  end it waits up to ten seconds, and no more.
- **Response time** is measured in the browser, from the moment the question's audio stops
  playing to the first sound of your answer (`lib/audio/`), on the audio clock. That clock is
  checked against real time every half second, because on some machines it runs slow while the
  voice is connected. Accuracy is proven on recordings (within 150 ms); with a live voice on real
  hardware it is corrected but not yet independently verified.
- **Your partner's "mm-hm" isn't a question.** The app tells an acknowledgement from a short
  question by the voice's own transcript, kept only as word counts.
- **The model never produces a number.** Code computes every score, time and count. Where a model
  helps (is "spatula" a kitchen tool? did they say this key point?) it returns only yes or no, and
  code does the counting.
- **Drills** play pre-recorded prompts, so their timing is exact.

### Where things are

| Folder | What's in it |
| --- | --- |
| `app/` | Pages and the API routes, which keep the key on the server |
| `components/session/` | Home, mic check, countdown, the live session and the scorecard |
| `components/seam/` | The design: styles, the moving edge, the zip chart |
| `lib/settings.ts`, `lib/look.ts` | Settings kept on the device, and the look a person can pick (colours, edge, chime) |
| `lib/conductor/` | The session plan and the clock that runs it |
| `lib/audio/` | The audio worklet host, voice activity detection, response-start and end-of-question detection |
| `lib/voice/` | The voice adapters: GPT-Live, Realtime and budget mode |
| `lib/game/`, `lib/drills/`, `lib/scoring/` | Game speed, the drills, and the scoring (pure functions over the session log) |
| `lib/plan/` | Question banks: written from pasted material by the server, or a built-in set picked on the device from a few words (`cue.ts`) |
| `lib/store/` | On-device storage (IndexedDB) and the numbers export |
| `lib/check/` | Reads a "Download my numbers" file: what happened in the session, and what today's code would decide |
| `content/` | Round instructions, closing lines, built-in question banks |
| `public/worklets/` | The AudioWorklet that timestamps every frame on the audio clock |
| `tests/` | Unit tests, recorded-audio timing tests, and browser runs of whole sessions |

## Accessibility

Everything works with a keyboard alone. Captions of the partner's speech can be switched on.
Selected states never rely on colour. Reduced-motion settings are respected. Sentences are 16 px
or larger. The dial and the chart have text for screen readers. Every colour pair you can pick
keeps at least the default's text contrast, and is checked on every screen.

## Tests

```bash
npm test
```

```bash
npm run build
```

After a build, the browser checks below run headless Chromium through Playwright, which is not a
dependency of the app: `npm install --no-save playwright && npx playwright install chromium`.
They write their results and screenshots to `test-results/`.

| Command | What it checks |
| --- | --- |
| `npm run test:timing` | Response start within 150 ms on 20 recordings with known timing, played in as a fake microphone (lab conditions: no live voice). The run checks its own rig first: if the recording and the audio clock drift apart, or the partner's channel is silent, it ends as a setup failure (exit 2) instead of blaming the measurement. `FREEZE_MS=30` shows what a CPU-starved machine reports. Each run's own recording is then replayed through the detectors, and must measure the same |
| `node tests/e2e/speed-load.mjs` | The Speed round's recorded clips on a slow connection with a cold cache: requests, bytes, time to the first clip, and any clip that had to wait for the network. `ROOT=<another checkout>` measures that build |
| `node tests/e2e/keyboard.mjs` | A keyboard-only run through a real session, the scorecard, History and Settings |
| `node tests/e2e/a11y.mjs` | Automated accessibility checks on every screen and state, in every colour pair, and reduced motion with every edge style |
| `node tests/e2e/all-modes.mjs` | Full sessions in every mode and length, in real time (needs a key) |
| `node tests/e2e/review.mjs` | Nothing measured shows at the end of a warm-up until "Review this warm-up" is tapped, whatever the result |
| `node tests/e2e/look.mjs` | The colours, edge and chime in Settings: applied at once, kept, there before the first paint, reset with Delete my data |
| `node tests/e2e/mic.mjs` | A blocked or missing microphone: what the screen says, that nothing is left listening, and that Retry microphone and Back both work. Then a phone call that stops the audio in the middle of a warm-up and gives it back, and the microphone free once the warm-up is over |
| `node tests/e2e/regressions.mjs` | Regression checks for past bugs, with the paid routes stubbed (no key needed) |
| `node tests/e2e/budget.mjs` | Budget mode end to end, with real API calls (needs a key) |
| `node tests/e2e/proof.mjs` | Proof mode and a rest session, in real time (needs a key) |
| `node tests/e2e/demo.mjs` | The hosted demo's limits, against a server in demo mode (no key needed) |
| `node tests/e2e/timings.mjs` | How long a person waits, with the test voice: page load to an actionable Start, microphone permission to the first prompt, the end of Speed to the first Game speed question. `ROOT=<another checkout>` measures that build |
| `node tests/robot/run.mjs` | Five whole warm-ups with a robot speaker (recorded lines as the microphone) against a deliberately messy test partner: pauses in the middle of an opening, echo, "mm-hm"s, stray words after a question, the Pause button pressed mid-opening, and short replies with a four-second think. Then it checks the session's numbers file, and the speaker's own log against what the session took the opening to be. `STUB=1` answers the paid routes in the browser, so a run costs nothing. `ONLY=general` runs a general warm-up seven ways instead (nothing typed, a few typed words, something only said aloud, a question bank that is slow or fails, two warm-ups in a row) and checks which questions were used, what the partner was told and what left the page |
| `npx tsx scripts/check-numbers.ts <file>` | Reads a "Download my numbers" file and lists what went wrong: an opening cut into or lost to a pause, a long answer never moved on or cut into too late for another question, an answer missed, a silence before the next round or after Lock in's last words, a partner turn that ran long, a session that ran off time. It also replays the session through today's code |

The robot can also talk to the real voice: `VOICE=live BASE_URL=<a deployment> node tests/robot/run.mjs`
(about 25 cents of OpenAI usage per warm-up, on that deployment's key). The Robot workflow
(`.github/workflows/robot.yml`) does this on preview deployments when a change touches answer
detection, Game speed or the voice path, and can be started by hand.

## Known limits

- Built and tested on a laptop with headphones, in Chrome and Edge. Phones are untested.
- The live partner needs an OpenAI key with GPT-Live access. Budget mode (Settings) doesn't use
  GPT-Live; its replies take a few seconds.
- Response times are proven on recordings. With a live voice they are corrected for clock drift
  but not independently verified.
- Whether it helps before a real event is the open question. Proof mode is there so you can check.

## Contributing

Issues and pull requests are welcome. Please run `npm run lint` and `npm test` before sending a
change, and keep three rules the design depends on:

1. **The model never produces a number.** Code computes every score, time and count; a model may
   only say yes or no about an item.
2. **The session always ends on time.** The conductor's clock ends rounds, not the model. When a
   round's last exchange is done it may hand over early, never late.
3. **Nothing new leaves the device.** If a change sends anything off the device, it goes in the
   Privacy table above and on the Settings screen.

## Credits

- [Schibsted Grotesk](https://github.com/schibsted/schibsted-grotesk), SIL Open Font License 1.1 (`app/fonts/OFL.txt`).
- Voice activity detection: [Silero VAD](https://github.com/snakers4/silero-vad) through
  [`@ricky0123/vad-web`](https://github.com/ricky0123/vad) (MIT and ISC).
- The pre-recorded clips in `public/audio/prompts/` (drill questions, digits and fixed lines) are
  AI-generated speech (OpenAI text-to-speech, `scripts/render-prompts.mjs`).
- The robot's lines in `tests/robot/clips/` are AI-generated speech too (`tests/robot/make-clips.mjs`).

## License

MIT. See `LICENSE`.
