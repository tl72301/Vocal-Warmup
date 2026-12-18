/** Shared WebRTC plumbing for both voice adapters. */

/**
 * Send copies of the mic tracks, never the session's own: a voice adapter
 * stops what it sent when it closes, and the session keeps using the mic
 * (analyzer, drills, the next voice) after a voice is let go. Returns the copies.
 */
export function addMicCopy(pc: Pick<RTCPeerConnection, "addTrack">, mic: MediaStream, makeStream: (tracks: MediaStreamTrack[]) => MediaStream = (t) => new MediaStream(t)): MediaStreamTrack[] {
  const tracks = mic.getAudioTracks().map((t) => t.clone());
  const own = makeStream(tracks);
  for (const t of tracks) pc.addTrack(t, own);
  return tracks;
}

export interface Negotiated {
  sessionId: string | null;
  sdp: string;
  createMs: number;
  /** The model and reply timing the server started the session with (GPT-Live). */
  model?: string;
  eagerness?: string;
}

/**
 * Create the offer, wait for ICE gathering (host candidates only, so this is
 * quick), and exchange it for the server's answer via our own API route.
 */
export async function negotiate(pc: RTCPeerConnection, endpoint: string, body: Record<string, unknown>): Promise<Negotiated> {
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await waitForIceGathering(pc, 3000);
  const sdp = pc.localDescription?.sdp;
  if (!sdp) throw new Error("Missing local SDP offer");

  const r = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, sdp }),
  });
  const data = (await r.json().catch(() => ({}))) as { error?: string; sessionId?: string | null; sdp?: string; createMs?: number; model?: string; eagerness?: string };
  if (!r.ok || !data.sdp) throw new Error(data.error ?? `Session request failed (${r.status})`);
  await pc.setRemoteDescription({ type: "answer", sdp: data.sdp });
  return { sessionId: data.sessionId ?? null, sdp: data.sdp, createMs: data.createMs ?? 0, model: data.model, eagerness: data.eagerness };
}

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === "complete") done();
    };
    // If gathering stalls we send what we have; host candidates come first.
    const timer = setTimeout(done, timeoutMs);
    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

/** An <audio> element that plays the AI voice. Kept attached: Chrome only feeds
 *  a remote WebRTC stream into Web Audio while a media element plays it. */
export function createPlayback(): HTMLAudioElement {
  const audio = document.createElement("audio");
  audio.autoplay = true;
  audio.setAttribute("playsinline", "");
  audio.dataset.role = "ai-voice";
  audio.style.display = "none";
  document.body.appendChild(audio);
  return audio;
}

export function send(dc: RTCDataChannel | null, event: Record<string, unknown>): boolean {
  if (!dc || dc.readyState !== "open") return false;
  dc.send(JSON.stringify(event));
  return true;
}

let counter = 0;
export const eventId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${(counter++).toString(36)}`;

/** Fade an element out (where volume is settable), then mute it. */
export function fadeElement(audio: HTMLAudioElement | null, sec: number): void {
  if (!audio) return;
  const start = performance.now();
  const from = audio.volume;
  const step = () => {
    const k = Math.min(1, (performance.now() - start) / (sec * 1000));
    try {
      audio.volume = Math.max(0, from * (1 - k));
    } catch {
      /* iOS: volume is read-only */
    }
    if (k < 1) requestAnimationFrame(step);
    else audio.muted = true;
  };
  requestAnimationFrame(step);
}
