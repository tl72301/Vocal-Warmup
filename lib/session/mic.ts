/**
 * Why the microphone couldn't be used, from the error's name (its message is
 * in the browser's language, so it can't be matched), and what to tell the
 * user. Every message ends on what to do next; the screen offers
 * "Retry microphone", a fresh attempt with the same setup.
 */

export type MicErrorKind = "denied" | "absent" | "busy" | "engine" | "ended" | "other";

export function micErrorKind(err: unknown): MicErrorKind {
  const name = err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "denied";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
      return "absent";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "busy";
    default:
      return "other";
  }
}

export const MIC_MESSAGES: Record<MicErrorKind, string> = {
  denied: "The microphone is blocked for this site. Allow it from the icon in the address bar, then tap Retry microphone.",
  absent: "No microphone was found. Plug one in, or choose one in your computer's sound settings, then tap Retry microphone.",
  busy: "Your microphone is in use by another app or tab, or it didn't start. Close the other app (a call, a recorder), then tap Retry microphone.",
  engine: "The listening part of the warm-up couldn't start in this browser. Tap Retry microphone, or reload the page. A recent Chrome or Edge works best.",
  ended: "Your microphone stopped. Check it's connected; until then, nothing you say can be heard or measured.",
  other: "The microphone couldn't start. Check it's connected, then tap Retry microphone.",
};
