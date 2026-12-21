// The automated speaker: stands in for the microphone and answers like a
// person. Injected before the app loads (Playwright addInitScript), with its
// plan in window.__robotConfig. It replaces getUserMedia with a stream it
// plays recorded lines into, and reads the session's state from
// window.__vocalWarmupLive (the app shows it with ?robot=1: labels and
// booleans only). It answers a second or so after the partner stops, keeps
// going through an "mm-hm", stops when the partner really cuts in (unless the
// line is protected, like an opening it was told to carry on with), and can
// add the partner's own voice as a short echo when it starts talking. A line
// can press Pause for a few seconds and then Resume ({ pause: seconds }).
// In a protected line it holds the floor: if the partner starts talking in one
// of its pauses, it picks the line up again a second later instead of waiting
// the pause out. Its log (window.__robotLog) is the ground truth a session is
// checked against: every clip's start and end, on the page's clock.
(() => {
  const cfg = window.__robotConfig;
  if (!cfg) return;
  const events = (window.__robotLog = []);
  const now = () => performance.now() / 1000;
  const note = (what, extra) => events.push({ t: +now().toFixed(2), what, ...extra });

  let ctx = null;
  let dest = null;
  const buffers = {};
  let ready = null;

  function setup() {
    if (ready) return ready;
    ctx = new AudioContext({ sampleRate: 48000 });
    dest = ctx.createMediaStreamDestination();
    // A faint room: digital silence isn't what a microphone hears.
    const n = ctx.createBuffer(1, 48000 * 2, 48000);
    const d = n.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * 0.0008;
    const floor = ctx.createBufferSource();
    floor.buffer = n;
    floor.loop = true;
    floor.connect(dest);
    floor.start();
    ready = (async () => {
      await ctx.resume();
      const names = cfg.clips;
      await Promise.all(
        names.map(async (name) => {
          const r = await fetch(`${cfg.clipBase}/${name}.ogg`);
          buffers[name] = await ctx.decodeAudioData(await r.arrayBuffer());
        }),
      );
      note("ready", { clips: Object.keys(buffers).length });
    })();
    return ready;
  }

  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (!c || !c.audio) return original(c);
    await setup();
    return new MediaStream([dest.stream.getAudioTracks()[0].clone()]);
  };

  // ---- The session's own buttons, pressed the way a person would.
  function press(label) {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === label && !x.disabled);
    if (b) b.click();
    note(b ? "press" : "missing", { name: label });
  }

  // ---- Speaking: a line is a list of clip names, pauses (seconds) and button presses.
  let line = null; // { id, protect, cancelled, src, gain }
  let lineId = 0;
  let lastSpokeEnd = 0;

  function playClip(name, { gain = 1, maxSec = null } = {}) {
    return new Promise((resolve) => {
      if (!buffers[name]) {
        note("missing", { name });
        return resolve();
      }
      const src = ctx.createBufferSource();
      src.buffer = buffers[name];
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(g).connect(dest);
      // The ground truth: when this clip really sounded (an echo is not the speaker's own line).
      const mine = !maxSec;
      src.onended = () => {
        if (mine) note("clipEnd", { name });
        resolve();
      };
      src.start();
      if (mine) note("clip", { name });
      if (maxSec) {
        g.gain.setValueAtTime(gain, ctx.currentTime + maxSec - 0.08);
        g.gain.linearRampToValueAtTime(0, ctx.currentTime + maxSec);
        src.stop(ctx.currentTime + maxSec + 0.01);
      }
      if (line && !maxSec) Object.assign(line, { src, gain: g });
    });
  }

  /** A silence inside a line. In a protected line, a partner that starts talking in it is talked over a second later. */
  const HOLD_FLOOR_SEC = 1;
  let partnerSpeaking = false;
  async function pause(sec, protect) {
    const until = now() + sec;
    let heldFrom = null;
    while (now() < until) {
      if (protect && partnerSpeaking && heldFrom === null) heldFrom = now();
      if (heldFrom !== null && now() - heldFrom >= HOLD_FLOOR_SEC) {
        note("hold", { leftSec: +(until - now()).toFixed(2) });
        return;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  async function say(items, { protect = false, why = "" } = {}) {
    stop("replaced");
    const me = (line = { id: ++lineId, protect, cancelled: false, src: null, gain: null });
    note("say", { items: items.map((x) => (typeof x === "object" ? `[pause ${x.pause} s]` : x)).join(" "), protect, why });
    for (const it of items) {
      if (me.cancelled) break;
      if (typeof it === "number") await pause(it, protect);
      else if (typeof it === "object") {
        // Pause the session for a moment, then carry on where it left off.
        press("Pause");
        await new Promise((r) => setTimeout(r, it.pause * 1000));
        press("Resume");
        await new Promise((r) => setTimeout(r, 1000));
      } else await playClip(it);
    }
    if (line === me) {
      line = null;
      lastSpokeEnd = now();
      note("done", { id: me.id });
    }
  }

  function stop(why) {
    if (!line) return;
    const me = line;
    me.cancelled = true;
    if (me.gain && me.src) {
      me.gain.gain.setValueAtTime(me.gain.gain.value, ctx.currentTime);
      me.gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.15);
      me.src.stop(ctx.currentTime + 0.16);
    }
    line = null;
    lastSpokeEnd = now();
    note("stop", { why });
  }

  // ---- Listening: the session's state, every 50 ms.
  const plan = cfg.plan;
  const SHORT_SEC = 0.9;
  let round = null;
  let turnInRound = 0;
  const used = {};
  let aiWas = false;
  let aiStartAt = 0;
  let aiEndAt = 0;
  // End of the partner's last real turn (not an "mm-hm" or a stray word after it).
  let turnEndAt = 0;
  let answeredFor = 0;
  let replyAt = null;
  let hello = false;
  let sprintOn = false;
  let echoedRound = null;
  let yieldAt = null;

  const pick = (list) => {
    const k = list.join(",");
    used[k] = (used[k] ?? 0) + 1;
    return list[(used[k] - 1) % list.length];
  };

  function reply(L) {
    const r = L.round;
    turnInRound++;
    if (r === "loosen") return say([pick(plan.loosen)], { why: "loosen" });
    if (r === "speed") return say([pick(plan.speed)], { why: "speed" });
    if (r === "lockin") {
      const it = pick(plan.lockin);
      return say(Array.isArray(it) ? it : [it], { why: "lockin" });
    }
    if (r === "game") {
      if (turnInRound === 1 && L.prompt === "opener") return say(plan.opening, { protect: true, why: "opening" });
      const answers = plan.game;
      const i = (used.__game = (used.__game ?? 0) + 1) - 1;
      return say(answers[Math.min(i, answers.length - 1)], { why: `game answer ${i + 1}` });
    }
  }

  setInterval(() => {
    const L = window.__vocalWarmupLive;
    if (!L || !ctx) return;
    const t = now();
    partnerSpeaking = !!L.aiSpeaking;
    if (L.stage === "preflight" && !L.heardYou && !hello && ready) {
      hello = true;
      ready.then(() => say(["hello"], { why: "mic check" }));
    }
    if (L.stage !== "session") return;
    if (L.round !== round) {
      round = L.round;
      turnInRound = 0;
      // A new round: wait for its first ask, not answer the last round's.
      answeredFor = turnEndAt;
      replyAt = null;
      note("round", { round });
    }
    if (L.aiSpeaking && !aiWas) {
      aiStartAt = t;
      // The partner's voice leaking into the mic as it starts, once per spoken round.
      if (cfg.echo && !line && echoedRound !== round && ["loosen", "game", "lockin"].includes(round)) {
        echoedRound = round;
        playClip("echo", { gain: 0.45, maxSec: 0.6 });
        note("echo");
      }
      // Someone talking over us: keep going through an "mm-hm", stop if it's a real turn.
      if (line && !line.protect) yieldAt = t + 1.0;
    }
    if (!L.aiSpeaking && aiWas) {
      aiEndAt = t;
      // Seen here, with the detector's 0.35 s hangover: an "mm-hm" or a "Ready?" lasts under 0.8 s, "Why?" about 1.1 s.
      if (aiEndAt - aiStartAt > SHORT_SEC) turnEndAt = aiEndAt;
      note("partner", { sec: +(aiEndAt - aiStartAt).toFixed(2) });
    }
    aiWas = L.aiSpeaking;
    if (yieldAt !== null && t >= yieldAt) {
      if (L.aiSpeaking && line && !line.protect) stop("partner cut in");
      yieldAt = null;
    }
    // The category sprint: list things for its 30 seconds.
    if (L.speed === "sprint" && !sprintOn) {
      sprintOn = true;
      say([plan.sprint], { why: "sprint" });
    }
    if (L.speed !== "sprint") sprintOn = false;
    if (L.speed === "sprint") return;
    // Answer a real turn the partner finished after we last spoke, a second or so after the partner
    // last made a sound: an "mm-hm" or a stray word after the turn delays the answer, it doesn't cancel it.
    if (!line && !L.aiSpeaking && turnEndAt > answeredFor && turnEndAt > lastSpokeEnd - 0.1) {
      if (replyAt === null) replyAt = aiEndAt + cfg.replyAfterSec[0] + Math.random() * (cfg.replyAfterSec[1] - cfg.replyAfterSec[0]);
      if (t >= replyAt) {
        answeredFor = turnEndAt;
        replyAt = null;
        reply(L);
      }
    } else if (L.aiSpeaking) replyAt = null;
  }, 50);
})();
