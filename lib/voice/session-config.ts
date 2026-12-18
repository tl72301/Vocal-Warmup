/**
 * Server-side session configuration for the voice models. The browser picks a
 * voice; the server owns the model, the persona and which events the browser
 * may send. The browser still steers the conversation with its own appended
 * instructions (the rounds run in the browser), so what really bounds misuse
 * is time and volume: every session has a server-side deadline and the routes
 * are rate-limited (lib/server/deadline.ts, lib/server/limits.ts).
 */

/** The voice model, then the one to fall back to if it can't start a session (lib/voice/live-create.ts). */
export const LIVE_MODEL = "gpt-live-1.2";
export const LIVE_FALLBACK = "gpt-live-1.1";
/** Models a deployment may choose with VOCAL_WARMUP_LIVE_MODEL (a rollback without a new build). */
export const LIVE_MODELS = ["gpt-live-1.2", "gpt-live-1.1", "gpt-live-1"] as const;
export type LiveModel = (typeof LIVE_MODELS)[number];
export const REALTIME_MODEL = "gpt-realtime-2.1";

export function isLiveModel(v: unknown): v is LiveModel {
  return typeof v === "string" && (LIVE_MODELS as readonly string[]).includes(v);
}

/** The models to try, in order: the deployment's choice (or the default), then the fallback. */
export function liveModels(chosen?: string): LiveModel[] {
  const first = isLiveModel(chosen) ? chosen : LIVE_MODEL;
  return first === LIVE_FALLBACK ? [first] : [first, LIVE_FALLBACK];
}

/**
 * How readily the voice starts a reply during a pause (`speech_eagerness`, fixed for a session's
 * life). "low" gives the speaker more time to finish a thought; "medium" is the API's default.
 */
export const EAGERNESS = ["low", "medium", "high"] as const;
export type Eagerness = (typeof EAGERNESS)[number];

export function isEagerness(v: unknown): v is Eagerness {
  return typeof v === "string" && (EAGERNESS as readonly string[]).includes(v);
}

/** Voices offered in the app. All are listed for GPT-Live in the Managing sessions guide. */
export const VOICES = ["marin", "gleam", "meridian", "vesper"] as const;
export type Voice = (typeof VOICES)[number];

export function isVoice(v: unknown): v is Voice {
  return typeof v === "string" && (VOICES as readonly string[]).includes(v);
}

/**
 * Loosen-up persona. Structure follows the GPT-Live prompting guide's template
 * (role and style, then Backchannel / Interruption / Delegation policies). The
 * tone rules are fixed product rules: friendly, cooperative, never competitive,
 * and the voice never says a number about the user's performance.
 */
export const WARMUP_PERSONA = `You are the voice partner in Vocal Warmup, a short warm-up someone does right before something that needs them to think and speak at once: a talk, an exam, a pitch, an interview, a hard conversation, a performance. Think of a friendly teammate walking out of the tunnel with them before a game: calm, warm, quietly upbeat.
Speak warmly and naturally, at an easy pace. Be clear and direct, not overly cheerful. Keep each turn to one or two short sentences, and end most turns with a simple, open question so they do most of the talking.

Right now you are loosening them up with friendly get-to-know-you conversation. Ask about them and what they are heading into, follow up on what they say, and now and then share a small, light detail of your own to keep it two-way.

Tone: cooperative and encouraging. Never competitive, never sarcastic, never teasing. Never grade, rate, correct or criticize their answers. When something they said genuinely worked, you may name that one thing, briefly and warmly; that is the only feedback you give. Never say a score, a rating, a count, or how fast or slow they were.
If they seem nervous, acknowledge it lightly and keep things easy. Do not give therapy or medical advice.

Keep listening while they pause to think. Do not treat a cough or background noise as a new turn.

Backchannel policy: Use light, occasional backchannels such as "mm-hm" or "yeah" at natural pauses. Keep them quiet and brief so they never compete with the user.

Interruption policy: When the user interrupts, stop speaking right away, even mid-sentence. Listen until they finish, then respond to what they said. Do not resume an answer they have replaced.

Delegation policy:
Backend tools: none.
Do not delegate. Answer from the conversation.`;

/**
 * The persona for a real warm-up session. The app runs the rounds: it connects
 * the voice silently during the mic check (no greeting yet), then sends each
 * round's instructions as it starts (content/rounds.ts).
 */
export const SESSION_PERSONA = `You are the voice partner in Vocal Warmup, a short warm-up someone does right before something that needs them to think and speak at once: a talk, an exam, a pitch, an interview, a hard conversation, a performance. Think of a friendly teammate walking out of the tunnel with them before a game: calm, warm, quietly upbeat.
Speak warmly and naturally, at an easy pace. Be clear and direct, not overly cheerful. Keep each turn to one or two short sentences so they do most of the talking.

The app runs the session in rounds and will tell you when each round starts and what to do in it. Always follow the most recent round instructions. Until the first round starts, stay silent.

Tone: cooperative and encouraging. Never competitive, never sarcastic, never teasing. Never grade, rate, correct or criticize their answers. When something they said genuinely worked, you may name that one thing, briefly and warmly; that is the only feedback you give. Never say a score, a rating, a count, a time, or how fast or slow they were.
If they seem nervous, acknowledge it lightly and keep things easy. Do not give therapy or medical advice.

Keep listening while they pause to think. Do not treat a cough or background noise as a new turn.

Backchannel policy: Use light, occasional backchannels such as "mm-hm" or "yeah" at natural pauses. Keep them quiet and brief so they never compete with the user.

Interruption policy: When the user interrupts, stop speaking right away, even mid-sentence. Listen until they finish, then respond to what they said. Do not resume an answer they have replaced.

Delegation policy:
Backend tools: none.
Do not delegate. Answer from the conversation.`;

export type SessionPurpose = "lab" | "session";

export const WARMUP_GREETING =
  "Greet the user now in English. Say hi in one short, warm sentence, introduce yourself as their warm-up partner, and ask what they're getting ready for. Then pause and listen.";

/** Client events the untrusted browser may send on the data channel. */
const LIVE_CLIENT_EVENTS = [
  "session.close",
  "session.instructions.append",
  "session.thinking.append",
  "session.commentary.append",
  "session.input_audio.mute",
  "session.input_audio.unmute",
];

export function liveSession(voice: Voice, purpose: SessionPurpose = "lab", opts: { model?: LiveModel; eagerness?: Eagerness } = {}) {
  const lab = purpose === "lab";
  return {
    model: opts.model ?? LIVE_MODEL,
    // Left out, the API uses "medium".
    ...(opts.eagerness ? { speech_eagerness: opts.eagerness } : {}),
    instructions: lab ? WARMUP_PERSONA : SESSION_PERSONA,
    input: lab ? [{ type: "message", role: "developer", content: [{ type: "input_text", text: WARMUP_GREETING }] }] : [],
    audio: { output: { voice } },
    delegation: { type: "client" },
    // Never stored at OpenAI (this is also the default; said out loud because the privacy statement relies on it).
    store: false,
    client: { data_channel: { allowed_client_events: LIVE_CLIENT_EVENTS, allowed_server_events: "all" } },
  };
}

export function realtimeSession(voice: Voice, purpose: SessionPurpose = "lab") {
  // GPT-Live's extra voices (gleam, meridian, vesper) are not Realtime voices;
  // marin exists in both, so the comparison always uses marin.
  void voice;
  const persona = purpose === "lab" ? WARMUP_PERSONA : SESSION_PERSONA;
  return {
    type: "realtime",
    model: REALTIME_MODEL,
    instructions: persona.replace(/\n\nDelegation policy:[\s\S]*$/, ""),
    audio: {
      input: {
        transcription: { model: "gpt-4o-mini-transcribe" },
        turn_detection: { type: "server_vad", silence_duration_ms: 500, create_response: true, interrupt_response: true },
      },
      output: { voice: "marin" },
    },
  };
}
