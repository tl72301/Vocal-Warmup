"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { MODES, ROUND_NAMES, isByCode, planHeading, planSession, promisesScore, sameRounds, type LengthMin, type Mode, type RoundId } from "@/lib/conductor/plan";
import { PREFLIGHT_ALLOWANCE_SEC } from "@/lib/conductor/conductor";
import { calendarReminderOk, downloadIcs, linkedEventAt, parseSessionLink, warmupWindow } from "@/lib/calendar/ics";
import { MAX_MATERIAL_CHARS_CLIENT, emptyDraft, hasWarmedUpBefore, loadSetup, saveSetup, type Draft } from "@/lib/plan/setup-store";
import { MAX_AHEAD_MS, parseTimeEntry, quickStartAt, timeEntryProblem } from "@/lib/time-entry";
import { MIN_MATERIAL_CHARS, getBank, hasMaterial, materialState } from "@/lib/plan/client";
import { SET_LABEL, SET_NAME, situationOf } from "@/lib/plan/cue";
import { loadSettings, useSettings } from "@/lib/settings";
import { bestsFor, visibleNow } from "@/lib/store/db";
import { Arrow, Check } from "@/components/seam/Icons";
import { TopBar } from "@/components/seam/TopBar";
import s from "@/components/seam/seam.module.css";
import { clock, timeOfDay } from "./VocalWarmup";

const BLURB: Record<Mode, string> = {
  presentation: "A talk, a pitch, a class or a toast. You'll give your opening, then answer audience-style questions.",
  exam: "An oral exam, a viva, a defence or a test. You'll explain ideas quickly and switch between topics.",
  interview: "A job, school or panel interview. You'll get likely questions, a timed opener and quick follow-ups.",
  quick: "Anything else that needs your brain and your voice: a hard conversation, a pitch, a call, a meeting, a toast.",
};

const MATERIAL_PLACEHOLDER: Record<Mode, string> = {
  interview: "For example, the job post or a few notes about the role.",
  exam: "For example, your notes, the syllabus or a list of topics.",
  presentation: "For example, your outline, your notes or a draft.",
  quick: "For example, “best man speech”, or a line or two about what's coming up.",
};

/**
 * What Home says under a note too short to write questions from. In a general warm-up a few words
 * still count: they pick a built-in set on this device, and only the kind of moment is passed on.
 */
function shortNoteLine(mode: Mode, material: string): string {
  const more = MIN_MATERIAL_CHARS - material.trim().length;
  if (mode !== "quick") return `Too short to write questions from yet: ${more} more characters, like who it's with or what you want from it. Nothing is sent until then; start now and you get general questions.`;
  const kind = situationOf(material);
  const picked = kind
    ? `It picks the built-in ${SET_NAME[kind]} questions, and your partner is told only that it's ${SET_LABEL[kind]}.`
    : "It gets the built-in questions about what's ahead.";
  return `A short note stays on this device. ${picked} With ${more} more characters, like who it's with or what you want from it, the questions are written from your note instead, which sends it to OpenAI.`;
}

/** What happens in each round, in plain words, for the plan on Home. */
const ROUND_HELP: Record<RoundId, string> = {
  loosen: "An easy chat with your partner. Nothing to get right.",
  speed: "Quick drills: name as many things as you can, then fast questions that jump between topics.",
  game: "Questions on your material. They build as you warm up, then ease off so you finish on ones you know.",
  lockin: "Say your key points out loud. Your partner says them back.",
  check1: "Proof mode: say a string of digits backwards. A before-and-after check.",
  check2: "The same digit check again, to compare with the first.",
  rest: "Quiet time, the same length as a warm-up, to compare against.",
};

/** A general warm-up's questions fit what's ahead only if that's known; they work either way. */
const roundHelp = (id: RoundId, mode: Mode): string =>
  id === "game" && mode === "quick" ? "A few questions that fit what's ahead, if you've said what it is, and easy open ones if you haven't. They build, then ease off." : ROUND_HELP[id];

const POINT_HINT: Record<Mode, string> = {
  interview: "What should they remember about you?",
  exam: "An idea you want ready",
  presentation: "A message the audience should leave with",
  quick: "Something you want to get across",
};

/** Opening-length targets for a talk (the user's own target). */
const TARGETS = [
  { sec: 30, short: "30 s", long: "30 seconds" },
  { sec: 60, short: "1 min", long: "1 minute" },
  { sec: 90, short: "1½ min", long: "1 and a half minutes" },
  { sec: 120, short: "2 min", long: "2 minutes" },
] as const;


/** The plan strip: spoken rounds darken as the warm-up builds; checks and rests stay faint. */
function stripOpacity(ids: RoundId[], i: number): number {
  const quiet = (id: RoundId) => isByCode(id) && id !== "speed";
  if (quiet(ids[i])) return 0.22;
  const spoken = ids.filter((id) => !quiet(id));
  const k = ids.slice(0, i).filter((id) => !quiet(id)).length + (4 - spoken.length);
  return [0.35, 0.55, 0.8, 1][Math.max(0, Math.min(3, k))];
}

/** Quick ways to say when the event starts; each sets that time from now, adjustable in 5-minute steps. */
const QUICK_STARTS = [
  { min: 15, label: "In 15 min" },
  { min: 30, label: "In 30 min" },
  { min: 60, label: "In 1 hour" },
  { min: 120, label: "In 2 hours" },
] as const;
const STEP_MIN = 5;
/** Automatic reads of one mode's material per visit; after that, suggestions wait for a tap. */
const AUTO_READS = 3;

/** "In 48 minutes", "In 1 hour 20 minutes". */
function untilWords(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return "Starting now.";
  const h = Math.floor(m / 60);
  const r = m % 60;
  const mins = (n: number) => `${n} minute${n === 1 ? "" : "s"}`;
  if (!h) return `In ${mins(m)}.`;
  return `In ${h} hour${h === 1 ? "" : "s"}${r ? ` ${mins(r)}` : ""}.`;
}

/** Grow a one-line text box to fit what's in it (browsers without CSS field-sizing). */
function fitHeight(el: HTMLTextAreaElement | null): void {
  if (!el || (typeof CSS !== "undefined" && CSS.supports("field-sizing", "content"))) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + 2}px`;
}

export interface SetupChoice {
  mode: Mode;
  lengthMin: LengthMin;
  eventStartsAtMs: number | null;
  material: string;
  keyPoints: string[];
  presentationTargetSec: number;
  /** Proof mode: run a rest session (two checks with quiet time between) instead of a warm-up. */
  rest?: boolean;
}

/**
 * Home. What it is and what's coming up sit in your partner's field, the
 * warm-up is the band of light, and what you want to get across sits in yours.
 */
export function Setup({
  onStart,
  blocked,
  voiceTag,
  proof = false,
  demo = false,
  lab = false,
}: {
  onStart: (s: SetupChoice) => void;
  blocked?: string | null;
  voiceTag?: string | null;
  proof?: boolean;
  /** The hosted demo: five-minute "Something else" warm-ups only. */
  demo?: boolean;
  /** Whether this server runs the voice lab (off on public servers by default). */
  lab?: boolean;
}) {
  // The hosted demo only runs five-minute "Something else" warm-ups, and the server says so before the first paint.
  const [mode, setMode] = useState<Mode>(demo ? "quick" : "presentation");
  const [lengthMin, setLength] = useState<LengthMin>(10);
  /** When the user's event starts (epoch ms), or null for no set time. */
  const [eventAt, setEventAt] = useState<number | null>(null);
  const timeRef = useRef<HTMLInputElement>(null);
  /** What is being typed into the start time, or null when it just shows the time. */
  const [timeText, setTimeText] = useState<string | null>(null);
  /** Why the typed start time wasn't used: not a time, or not coming up soon. */
  const [timeProblem, setTimeProblem] = useState<"not_a_time" | "too_far" | null>(null);
  /** A calendar link's start time had already passed when it was opened. */
  const [linkExpired, setLinkExpired] = useState(false);
  // Someone who has warmed up here before doesn't need the introduction again.
  const [returning, setReturning] = useState(false);
  // A phone can run it, but it was built and tested on a laptop.
  const [onPhone, setOnPhone] = useState(false);
  const firstStartRef = useRef<HTMLButtonElement>(null);
  const hadTime = useRef(false);
  const [now, setNow] = useState(() => Date.now());
  // One draft (material and key points) per mode, for this visit.
  const [drafts, setDrafts] = useState<Partial<Record<Mode, Draft>>>({});
  const draft = drafts[mode] ?? emptyDraft();
  const material = draft.material;
  const points = draft.keyPoints;
  const setMaterial = (v: string) => setDrafts((d) => ({ ...d, [mode]: { ...(d[mode] ?? emptyDraft()), material: v } }));
  const setPoints = (f: (cur: string[]) => string[]) => setDrafts((d) => ({ ...d, [mode]: { ...(d[mode] ?? emptyDraft()), keyPoints: f((d[mode] ?? emptyDraft()).keyPoints) } }));
  const [target, setTarget] = useState<number>(60);
  // Suggested key points: read from the material on their own once it settles.
  const [ideas, setIdeas] = useState<string[] | null>(null);
  const [suggest, setSuggest] = useState<"idle" | "busy" | "failed" | "ask">("idle");
  // After a few automatic reads of one draft, further ones wait for a tap (each new draft is a new request).
  const autoReads = useRef<Partial<Record<Mode, number>>>({});
  const manualRead = useRef(false);
  const readSoon = useRef(false);
  const [readNow, setReadNow] = useState(0);
  const [best, setBest] = useState<{ warmup: number | null; count: number } | null>(null);
  // Numbers stay out of the way unless Settings says to show them (the default keeps them behind a tap).
  const { hideScore } = useSettings();
  const [loaded, setLoaded] = useState(false);

  // Material and key points are kept for this visit only (never on a server).
  // A calendar link (?mode=…&len=…&at=…) fills in the mode, length and start time.
  useEffect(() => {
    const saved = loadSetup();
    if (saved) {
      if (!demo) setMode(saved.mode);
      setDrafts(saved.drafts);
      setTarget(saved.presentationTargetSec);
      if (saved.eventAt) setEventAt(saved.eventAt);
      if (saved.lengthMin) setLength(saved.lengthMin);
    }
    setReturning(hasWarmedUpBefore());
    setOnPhone(window.matchMedia("(pointer: coarse)").matches && window.innerWidth < 700);
    const link = parseSessionLink(window.location.search);
    if (link.mode && !demo) setMode(link.mode);
    if (link.lengthMin) setLength(link.lengthMin);
    const linked = linkedEventAt(link, Date.now());
    if (linked.eventAt !== null) setEventAt(linked.eventAt);
    setLinkExpired(linked.expired);
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (loaded) saveSetup({ mode, drafts, presentationTargetSec: target, eventAt, lengthMin });
  }, [loaded, mode, drafts, target, eventAt, lengthMin]);

  /** A typed start time: read it forgivingly; if it isn't a time coming up soon, put the old one back and say how. */
  const commitTime = () => {
    if (timeText === null) return;
    const problem = timeText.trim() === "" ? null : timeEntryProblem(timeText, Date.now());
    const t = parseTimeEntry(timeText, Date.now());
    if (!problem && t !== null) {
      setEventAt(t);
      setLinkExpired(false);
    }
    setTimeProblem(problem);
    setTimeText(null);
  };

  // Suggestions come by themselves: soon after a paste or leaving the box, or after a pause in typing.
  // One question-bank request per material (cached on this device); the session reuses it.
  useEffect(() => {
    setIdeas(null);
    setSuggest("idle");
    if (!hasMaterial(material)) return;
    let live = true;
    const manual = manualRead.current;
    manualRead.current = false;
    if (!manual && (autoReads.current[mode] ?? 0) >= AUTO_READS) {
      setSuggest("ask");
      return;
    }
    // A moment after a paste (long enough to undo a wrong one), or after a pause in typing.
    const delay = manual ? 0 : readSoon.current ? 1500 : 3500;
    readSoon.current = false;
    const id = setTimeout(() => {
      if (!manual) autoReads.current[mode] = (autoReads.current[mode] ?? 0) + 1;
      setSuggest("busy");
      getBank(mode, material)
        .then((bank) => {
          if (!live) return;
          setIdeas(bank.keyPoints.slice(0, 3));
          setSuggest("idle");
        })
        .catch(() => live && setSuggest("failed"));
    }, delay);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [mode, material, readNow]);

  // The time controls swap places: keep focus on what replaced the button you pressed.
  useEffect(() => {
    if (eventAt !== null && !hadTime.current) timeRef.current?.focus();
    if (eventAt === null && hadTime.current) firstStartRef.current?.focus();
    hadTime.current = eventAt !== null;
  }, [eventAt]);

  // Keep the preview honest as the clock moves.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);

  // The personal-best line.
  useEffect(() => {
    let live = true;
    // A score still saved for later (Settings) is left out, so this line can't give it away.
    void bestsFor(mode, undefined, visibleNow(loadSettings().hideScore)).then((b) => live && setBest(b));
    return () => {
      live = false;
    };
  }, [mode]);

  // Points filled in by code (a suggestion, a saved setup) need their boxes fitted too.
  useEffect(() => {
    document.querySelectorAll<HTMLTextAreaElement>("textarea[aria-label^='Key point']").forEach(fitHeight);
  }, [points]);

  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  /** A suggestion goes into the first empty box. */
  const addIdea = (idea: string) =>
    setPoints((cur) => {
      const i = cur.findIndex((p) => !p.trim());
      return i < 0 || cur.some((p) => same(p, idea)) ? cur : cur.map((p, k) => (k === i ? idea : p));
    });
  const addAll = () =>
    setPoints((cur) => {
      const left = (ideas ?? []).filter((x) => !cur.some((p) => same(p, x)));
      return cur.map((p) => (p.trim() ? p : (left.shift() ?? "")));
    });

  const eventMs = eventAt;
  const passed = eventMs !== null && eventMs <= now;
  // The hosted demo runs five-minute warm-ups only: preview the length Start will ask for.
  const length = demo ? 5 : lengthMin;
  const planAt = (t: number, p: boolean) =>
    planSession({ mode, lengthMin: length, eventStartsAtMs: p ? null : eventMs, nowMs: t + PREFLIGHT_ALLOWANCE_SEC * 1000, proof });
  const plan = useMemo(() => planAt(now, passed), [mode, length, eventMs, passed, now, proof]);
  const m = MODES.find((x) => x.id === mode)!;
  const eventWord = m.event;
  /**
   * The screen's clock moves every 5 s. If the start time has passed, or the plan has changed
   * (Lock in only now, or too late), since then, show that instead of starting: what starts is
   * always what the screen said. A short plan a 15 s step shorter is the same plan: it starts.
   */
  const startsAsShown = (): boolean => {
    const t = Date.now();
    const p = eventMs !== null && eventMs <= t;
    if (p === passed && sameRounds(planAt(t, p), plan)) return true;
    setNow(t);
    return false;
  };
  // A rest session has its own plan (two checks around quiet time), so it decides its own button.
  const restPlan = useMemo(
    () => (proof ? planSession({ mode, lengthMin: length, eventStartsAtMs: passed ? null : eventMs, nowMs: now + PREFLIGHT_ALLOWANCE_SEC * 1000, rest: true }) : null),
    [proof, mode, length, eventMs, passed, now],
  );
  const heading = planHeading(plan);

  // The session ends on the conductor's clock, which can let a closing sentence finish: "about" three minutes, never later than that by more than a few seconds.
  let note: string;
  if (passed) note = "That time has already passed. Change it or clear it, or start without a set time: the warm-up then simply runs its length.";
  else if (eventMs === null) note = linkExpired ? "The start time in your calendar link has passed. Set a new one, or start without one." : `Add your start time and the warm-up aims to finish about 3 minutes before it.`;
  else if (plan.kind === "full" && eventMs - plan.endsAtMs > 4 * 60_000)
    note = `Start by ${timeOfDay(warmupWindow(length, eventMs, { proof }).startMs)} to finish about three minutes before your ${eventWord}. Starting now, you're done around ${timeOfDay(plan.endsAtMs)}.`;
  else if (plan.kind === "full") note = `Done around ${timeOfDay(plan.endsAtMs)}, about three minutes before your ${eventWord}.`;
  else if (plan.kind === "shrunk") note = `Short on time: a ${clock(plan.totalSec)} warm-up that still aims to finish about 3 minutes before your ${eventWord}.`;
  else if (plan.kind === "lockin-only") note = `Time for your key points before your ${eventWord}.`;
  else note = `Your ${eventWord} is very close. Take a breath: you're ready.`;

  // The calendar entry's reminder is the warm-up's start: once that has passed, a reminder would arrive too late.
  const canCalendar = eventMs !== null && !passed && calendarReminderOk(length, eventMs, now, { proof });
  // Home is where a warm-up starts, not where one is reviewed: with numbers kept out of the way, no score is quoted here.
  const bestLine =
    best === null || hideScore
      ? ""
      : best.warmup === null
        ? "Your score is only ever compared with your own earlier warm-ups, never with anyone else."
        : `Your best ${m.name === "Something else" ? "" : `${m.name} `}warm-up so far: ${best.warmup}. Only ever compared with you.`;

  return (
    <main className={s.root} data-screen tabIndex={-1}>
      <section className={`${s.partner} ${s.block}`} aria-label="What's ahead">
        <div className={s.col}>
          <TopBar home>
            <nav className={s.nav} aria-label="Sections">
              {voiceTag && <span className={s.tag}>{voiceTag}</span>}
              <Link className={s.navLink} href="/history">
                History
              </Link>
              <Link className={s.navLink} href="/settings">
                Settings
              </Link>
            </nav>
          </TopBar>
          <div className={s.stack} style={{ paddingTop: 16 }}>
            <div className={s.intro}>
              <h1 className={s.hero}>Warm up out loud, right before it counts.</h1>
              <p className={s.lead}>
                {demo ? "Five minutes" : "Five, ten or fifteen minutes"} of conversation and quick questions with an AI voice partner. Finish by saying what matters.
              </p>
              <details className={s.more}>
                <summary>How it works</summary>
                <p className={s.body}>
                  Use it just before anything where you&apos;ll have to think and speak at once: a talk, an exam, a pitch, an interview, a hard conversation. It starts as an easy
                  chat, builds to quick questions on your own material, and aims to finish about three minutes before you start. Everything below is optional.
                </p>
              </details>
            </div>
            {/*
              Start is always on screen, at the foot, in your colour: someone with five minutes can begin
              at once, and everything after it is optional. It comes here in the reading and Tab order
              for the same reason.
            */}
            <div className={s.startBar} data-start-bar>
              <div className={s.col}>
                {blocked && (
                  <p className={s.notice} role="alert" style={{ margin: "0 0 10px" }}>
                    {blocked}
                  </p>
                )}
                <div className={s.startRow}>
                  <span className={`${s.startSummary} ${s.num}`}>{passed ? "No start time" : heading}</span>
                  <button
                    className={s.primary}
                    disabled={plan.kind === "too-late"}
                    onClick={() =>
                      startsAsShown() &&
                      onStart({
                        mode,
                        lengthMin: length as LengthMin,
                        // A passed time only gets here through the button that says so.
                        eventStartsAtMs: passed ? null : eventMs,
                        material: material.trim(),
                        keyPoints: points.map((p) => p.trim()).filter(Boolean),
                        presentationTargetSec: target,
                      })
                    }
                  >
                    {passed ? "Start without a set time" : "Start my warm-up"} <Arrow />
                  </button>
                </div>
              </div>
            </div>
            {demo ? (
              <p className={s.fine}>This is the hosted demo: five-minute warm-ups for anything, a few a day. Other modes and lengths run when you host Vocal Warmup yourself.</p>
            ) : (
              <fieldset className={s.radios}>
                <legend className={s.q}>What&apos;s coming up?</legend>
                <div className={s.modePills} style={{ marginTop: 12 }}>
                  {MODES.map((x) => (
                    <label key={x.id} className={`${s.radio} ${s.modePill}`}>
                      <input type="radio" name="mode" checked={mode === x.id} onChange={() => setMode(x.id)} />
                      <Check />
                      {x.name}
                    </label>
                  ))}
                </div>
                <p className={s.body} style={{ marginTop: 12 }}>
                  {BLURB[mode]}
                </p>
              </fieldset>
            )}
            <fieldset className={s.radios} aria-describedby="plan-note">
              <legend className={s.q}>
                When does your {eventWord} start? <span className={s.optional}>Optional</span>
              </legend>
              {eventAt === null ? (
                <>
                  <div className={s.modePills} style={{ marginTop: 12 }}>
                    {QUICK_STARTS.map((q, i) => (
                      <button
                        key={q.min}
                        ref={i === 0 ? firstStartRef : undefined}
                        type="button"
                        className={s.outline}
                        onClick={() => {
                          setEventAt(quickStartAt(q.min, Date.now()));
                          setLinkExpired(false);
                        }}
                      >
                        {q.label}
                      </button>
                    ))}
                  </div>
                  <p className={s.fine} style={{ marginTop: 10 }}>
                    Pick the nearest and adjust it after. Leave it and the warm-up simply runs its length.
                  </p>
                </>
              ) : (
                <>
                  <div className={s.startSet}>
                    <button type="button" className={s.stepBtn} aria-label={`${STEP_MIN} minutes earlier`} disabled={eventAt - STEP_MIN * 60_000 < now + STEP_MIN * 60_000} onClick={() => setEventAt(eventAt - STEP_MIN * 60_000)}>
                      <span aria-hidden>−</span>
                    </button>
                    <input
                      ref={timeRef}
                      className={s.startTime}
                      type="text"
                      inputMode="text"
                      autoComplete="off"
                      aria-label="Start time. Type a time, like 2:30 pm"
                      aria-describedby={timeProblem ? "time-hint" : undefined}
                      value={timeText ?? timeOfDay(eventAt)}
                      onChange={(e) => setTimeText(e.target.value)}
                      onBlur={commitTime}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitTime();
                        }
                        if (e.key === "Escape") setTimeText(null);
                      }}
                    />
                    <button type="button" className={s.stepBtn} aria-label={`${STEP_MIN} minutes later`} disabled={eventAt + STEP_MIN * 60_000 > now + MAX_AHEAD_MS} onClick={() => setEventAt(eventAt + STEP_MIN * 60_000)}>
                      <span aria-hidden>+</span>
                    </button>
                  </div>
                  <div className={s.rowWrap} style={{ marginTop: 4 }}>
                    <p className={s.body}>{passed ? "That time has passed." : untilWords(eventAt - now)}</p>
                    {timeProblem && (
                      <p id="time-hint" className={s.body} role="status">
                        {timeProblem === "too_far" ? "That's more than 12 hours away. Vocal Warmup is for something coming up soon." : "Type a time like 2:30 pm."}
                      </p>
                    )}
                    <button type="button" className={s.text} onClick={() => setEventAt(null)}>
                      Clear
                    </button>
                  </div>
                </>
              )}
            </fieldset>
            <label className={s.field}>
              <span className={s.q}>
                What should the questions be about? <span className={s.optional}>Optional</span>
              </span>
              <span className={s.body}>
                {mode === "quick"
                  ? "A few words are enough, or paste anything: notes, an outline, a job post. Your partner's later questions come from it."
                  : "Paste anything: notes, an outline, a job post, a syllabus. Your partner's questions come from it."}
              </span>
              <span className={s.fine}>What you paste goes to OpenAI a moment later, to suggest key points and write the questions. It isn&apos;t kept on a server; the questions are kept on this device, so the same material isn&apos;t sent twice.</span>
              <textarea
                className={s.material}
                value={material}
                maxLength={MAX_MATERIAL_CHARS_CLIENT}
                placeholder={MATERIAL_PLACEHOLDER[mode]}
                onChange={(e) => setMaterial(e.target.value)}
                onPaste={() => (readSoon.current = true)}
                onBlur={() => {
                  readSoon.current = true;
                  setReadNow((n) => n + 1);
                }}
                rows={4}
              />
              <span className={s.fine} aria-live="polite">
                {materialState(material) === "short" ? shortNoteLine(mode, material) : "Leave it empty and you get good general questions."}
              </span>
            </label>
          </div>
        </div>
      </section>

      <section className={s.band} aria-label="The warm-up">
        <div className={`${s.col} ${s.bandPad}`}>
          <div className={s.bandRow}>
            <h2 className={`${s.q} ${s.num}`}>{heading}</h2>
            {!demo && (
              <fieldset className={s.radios}>
                <legend className={s.srOnly}>Minutes</legend>
                <div className={s.discs}>
                  {([5, 10, 15] as LengthMin[]).map((l) => (
                    <label key={l} className={`${s.radio} ${s.disc}`}>
                      <input type="radio" name="minutes" aria-label={`${l} minutes`} checked={length === l} onChange={() => setLength(l)} />
                      <span className={s.num} aria-hidden>
                        {l}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </div>
          {plan.rounds.length > 0 && (
            <>
              <div className={s.strip} aria-hidden>
                {plan.rounds.map((r, i) => (
                  <i key={r.id} style={{ flexGrow: r.durationSec, opacity: stripOpacity(plan.rounds.map((x) => x.id), i) }} />
                ))}
              </div>
              <ol className={s.rounds} data-brief={returning} aria-label="Rounds">
                {plan.rounds.map((r) => (
                  <li key={r.id}>
                    <b>{ROUND_NAMES[r.id]}</b>
                    <span className={s.num}>{clock(r.durationSec)}</span>
                    {!returning && <p>{roundHelp(r.id, mode)}</p>}
                  </li>
                ))}
              </ol>
              {returning ? (
                <details className={s.more} style={{ marginBottom: 12 }}>
                  <summary>What happens in each round</summary>
                  <ul className={s.plainList}>
                    {plan.rounds.map((r) => (
                      <li key={r.id}>
                        <strong>{ROUND_NAMES[r.id]}:</strong> {roundHelp(r.id, mode)}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : (
                promisesScore(plan) && (
                  <p className={s.body} style={{ marginBottom: 12 }}>
                    {hideScore
                      ? "Nothing here is graded. If you like numbers, the timing from your warm-up waits behind a tap at the end; the app works it out, never the AI."
                      : "At the end you get a Warm-up score for how readily and smoothly you answered, once you've answered a few questions. The app works it out from timing, never the AI."}
                  </p>
                )
              )}
            </>
          )}
          <p id="plan-note" className={s.body} aria-live="polite">
            {note}
          </p>
          <div className={s.rowWrap} style={{ marginTop: 14 }}>
            <button
              className={s.outline}
              disabled={!canCalendar}
              aria-describedby={canCalendar ? undefined : "cal-hint"}
              onClick={() => eventMs !== null && downloadIcs({ mode, lengthMin: length as LengthMin, eventStartsAtMs: eventMs, origin: window.location.origin, nowMs: Date.now(), proof })}
            >
              Add to calendar
            </button>
            {!canCalendar && (
              <span id="cal-hint" className={s.fine}>
                {eventMs === null || passed ? "Needs your start time." : "Too close for a reminder: the warm-up should start now."}
              </span>
            )}
          </div>
        </div>
      </section>

      <section className={`${s.you} ${s.block}`} style={{ flex: 1 }} aria-label="You">
        <div className={s.col}>
          <div className={s.stack} style={{ paddingTop: 24 }}>
            <fieldset className={s.radios}>
              <legend className={s.q}>
                What do you want to get across? <span className={s.optional}>Optional</span>
              </legend>
              <p className={s.body} style={{ margin: "8px 0 6px" }}>
                Up to three points. In the last round you say them out loud, and afterwards you see a check next to each one you said.
              </p>
              <ol className={s.points}>
                {points.map((p, i) => (
                  <li key={i}>
                    <b aria-hidden>{i + 1}</b>
                    <textarea
                      className={s.point}
                      value={p}
                      rows={1}
                      maxLength={140}
                      aria-label={`Key point ${i + 1}`}
                      placeholder={i === 0 ? POINT_HINT[mode] : ""}
                      ref={fitHeight}
                      onInput={(e) => fitHeight(e.currentTarget)}
                      // One point per box: Enter moves on instead of starting a new line.
                      onKeyDown={(e) => {
                        if (e.key !== "Enter") return;
                        e.preventDefault();
                        const next = e.currentTarget.closest("li")?.nextElementSibling?.querySelector("textarea");
                        next?.focus();
                      }}
                      onChange={(e) => setPoints((cur) => cur.map((x, k) => (k === i ? e.target.value.replace(/\s*\n+\s*/g, " ") : x)))}
                    />
                  </li>
                ))}
              </ol>
              <div aria-live="polite" style={{ marginTop: 12 }}>
                {!hasMaterial(material) ? (
                  <p className={s.fine}>{materialState(material) === "short" ? "Add a few more words above and Vocal Warmup suggests three." : "Paste something above and Vocal Warmup suggests three."}</p>
                ) : suggest === "busy" ? (
                  <p className={s.fine}>Reading your material for suggestions…</p>
                ) : suggest === "failed" ? (
                  <p className={s.fine}>Couldn&apos;t suggest any just now. You can write your own.</p>
                ) : suggest === "ask" ? (
                  <button
                    type="button"
                    className={s.outline}
                    onClick={() => {
                      manualRead.current = true;
                      setReadNow((n) => n + 1);
                    }}
                  >
                    Suggest from my material
                  </button>
                ) : null}
              </div>
              {ideas && ideas.length > 0 && hasMaterial(material) && (
                <div className={s.ideas}>
                  <p className={s.label}>Suggested from your material</p>
                  <ul className={s.ideaList}>
                    {ideas.map((idea) => {
                      const added = points.some((p) => same(p, idea));
                      const full = points.every((p) => p.trim());
                      return (
                        <li key={idea}>
                          <button type="button" className={s.idea} data-added={added} disabled={added || full} onClick={() => addIdea(idea)}>
                            <span className={s.ideaMark} aria-hidden>
                              {added ? <Check /> : "+"}
                            </span>
                            <span>
                              {idea}
                              <span className={s.srOnly}>{added ? " (added)" : full ? " (clear a point to add this)" : ""}</span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {ideas.filter((x) => !points.some((p) => same(p, x))).length > 1 && points.filter((p) => !p.trim()).length > 1 && (
                    <button type="button" className={s.outline} onClick={addAll}>
                      Add all
                    </button>
                  )}
                </div>
              )}
              {points.some((p) => p.trim()) && (
                <button type="button" className={s.text} style={{ paddingLeft: 0, marginTop: 4 }} onClick={() => setPoints(() => ["", "", ""])}>
                  Clear the points
                </button>
              )}
            </fieldset>

            {/* The opening is given in Game speed: no target to set when there's no Game speed. */}
            {mode === "presentation" && promisesScore(plan) && (
              <fieldset className={s.radios}>
                <legend className={s.q}>How long should your opening be?</legend>
                <p className={s.body} style={{ margin: "8px 0 10px" }}>
                  You give your opening at the start of Game speed, and see how close you came to this.
                </p>
                <div className={s.discs}>
                  {TARGETS.map((t) => (
                    <label key={t.sec} className={`${s.radio} ${s.disc}`}>
                      <input type="radio" name="target" aria-label={t.long} checked={target === t.sec} onChange={() => setTarget(t.sec)} />
                      <span className={s.num} aria-hidden>
                        {t.short}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}

            {bestLine && <p className={s.body}>{bestLine}</p>}
            <p className={s.body}>
              After Start: a quick mic check, then a short countdown, then your partner says hello. Use headphones, somewhere you can talk out loud.
              {onPhone && " Vocal Warmup was built and tested on a laptop; on a phone it may not work as well yet."}
            </p>
            {proof && (
              <div className={s.rowWrap}>
                <button
                  className={s.outline}
                  disabled={!restPlan || restPlan.kind === "too-late" || passed}
                  onClick={() => startsAsShown() && onStart({ mode, lengthMin: length as LengthMin, eventStartsAtMs: eventMs, material: "", keyPoints: [], presentationTargetSec: target, rest: true })}
                >
                  Run a rest session instead
                </button>
                <span className={s.fine}>Proof mode: the same two number checks, with quiet time between. Something to compare your warm-ups with.</span>
              </div>
            )}
            <p className={s.fine}>
              Nothing is stored on a server. What goes to OpenAI: your voice while your partner is listening, short recordings from the drills, your material, your key points
              and the questions your partner asks, and what you say in Lock in as text, to check your key points. What you type here stays in this tab; each session, with the
              points you used, is kept on this device. <Link href="/settings">More in Settings</Link>.{" "}
              {lab && <a href="/lab">Voice lab</a>}
            </p>
            {/* Room for the Start bar, so the last lines can scroll clear of it. */}
            <div className={s.barSpace} aria-hidden />
          </div>
        </div>
      </section>
    </main>
  );
}
