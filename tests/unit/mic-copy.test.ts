import { describe, expect, it } from "vitest";
import { addMicCopy } from "@/lib/voice/webrtc";

/**
 * Regression: a voice adapter stops the tracks it sent when it closes. It used
 * to send the session's own mic track, so letting the voice go for the Speed
 * round switched the mic off for the rest of the session (first real-voice
 * test: nothing after Loosen up was heard or measured).
 */
class FakeTrack {
  readyState: "live" | "ended" = "live";
  constructor(readonly id: string) {}
  clone() {
    return new FakeTrack(`${this.id}-copy`);
  }
  stop() {
    this.readyState = "ended";
  }
}

describe("addMicCopy", () => {
  it("sends copies, so closing a voice leaves the session's mic on", () => {
    const original = new FakeTrack("mic");
    const mic = { getAudioTracks: () => [original] } as unknown as MediaStream;
    const sent: FakeTrack[] = [];
    const pc = { addTrack: (t: MediaStreamTrack) => sent.push(t as unknown as FakeTrack) } as unknown as RTCPeerConnection;
    addMicCopy(pc, mic, () => ({}) as MediaStream);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toBe(original);
    // What an adapter's close() does: stop every track it sent.
    sent.forEach((t) => t.stop());
    expect(original.readyState).toBe("live");
  });
});
