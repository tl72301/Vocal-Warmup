"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { DAILY_CAP_CHOICES, SESSION_LIVE_CAP_SEC, SETTINGS_VOICES, resetSettings, saveSettings, useSettings } from "@/lib/settings";
import { deleteAll, liveSecToday } from "@/lib/store/db";
import { downloadNumbers } from "@/lib/store/export";
import { Check } from "@/components/seam/Icons";
import { TopBar } from "@/components/seam/TopBar";
import s from "@/components/seam/seam.module.css";

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className={s.toggle}>
      <span>
        <strong className={s.body} style={{ display: "block", fontWeight: 700 }}>
          {label}
        </strong>
        <span className={s.fine}>{hint}</span>
      </span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className={s.switch} aria-hidden>
        <span>{checked ? "On" : "Off"}</span>
      </span>
    </label>
  );
}

/**
 * Settings, in the same three parts as everything else: your partner (voice,
 * captions, budget mode, the server's key), the warm-up between you (the cost
 * guard), and you (sound, the score, your data).
 */
export function Settings() {
  const settings = useSettings();
  const [key, setKey] = useState<boolean | null>(null);
  const [demo, setDemo] = useState(false);
  const [usedMin, setUsedMin] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/status")
      .then((r) => r.json())
      .then((j: { key?: boolean; demo?: boolean }) => {
        setKey(!!j.key);
        setDemo(!!j.demo);
      })
      .catch(() => setKey(false));
    void liveSecToday().then((sec) => setUsedMin(Math.round(sec / 60)));
  }, []);

  return (
    <main className={s.root}>
      <section className={`${s.partner} ${s.block}`}>
        <div className={s.col}>
          <TopBar>
            <nav className={s.nav} aria-label="Sections">
              <Link className={s.navLink} href="/history">
                History
              </Link>
            </nav>
          </TopBar>
          <h1 className={s.pageTitle}>Settings</h1>
          <h2 className={s.label} style={{ marginTop: 18 }}>
            Your partner
          </h2>

          <div className={s.setting}>
            <fieldset className={`${s.radios} ${s.voicePills}`}>
              <legend className={s.body} style={{ fontWeight: 700, marginBottom: 10 }}>
                Voice
              </legend>
              <div className={s.modePills}>
                {SETTINGS_VOICES.map((v) => (
                  <label key={v} className={`${s.radio} ${s.modePill}`}>
                    <input type="radio" name="voice" checked={settings.voice === v} onChange={() => saveSettings({ voice: v })} />
                    <Check />
                    {v}
                  </label>
                ))}
              </div>
            </fieldset>
            <p className={s.fine}>The quick drills in the Speed round are always read by Marin.</p>
          </div>

          <div className={s.setting}>
            <Toggle
              label="Captions"
              hint="Show your partner's words as text while it speaks. Nothing is saved."
              checked={settings.captions}
              onChange={(v) => saveSettings({ captions: v })}
            />
          </div>

          <div className={s.setting}>
            <Toggle
              label="Budget mode"
              hint="Takes turns instead of a live conversation: slower to reply, at a fraction of the cost. Your words are sent as text to write the reply."
              checked={settings.budget}
              onChange={(v) => saveSettings({ budget: v })}
            />
          </div>

          <div className={s.setting}>
            <p className={s.status} role="status">
              <span className={s.tickBox} data-done={key === true}>
                <Check />
              </span>
              {key === null ? "Checking the server's OpenAI key…" : key ? "The server has an OpenAI key" : "No OpenAI key on the server: the voice can't connect"}
            </p>
            <p className={s.fine}>
              The key lives in the server&apos;s environment. It never reaches this browser.
              {demo ? " This is the hosted demo: five-minute warm-ups only, with daily limits for each visitor and for everyone together." : ""}
            </p>
          </div>
        </div>
      </section>

      <section className={s.band}>
        <div className={`${s.col} ${s.bandPad}`}>
          <h2 className={s.label}>Cost guard</h2>
          <fieldset className={s.radios} style={{ marginTop: 10 }}>
            <legend className={s.body} style={{ fontWeight: 700, marginBottom: 8 }}>
              Most live-voice minutes in a day, on this device
            </legend>
            <div className={s.discs}>
              {DAILY_CAP_CHOICES.map((c) => (
                <label key={c} className={`${s.radio} ${s.disc}`}>
                  <input type="radio" name="cap" aria-label={`${c} minutes a day`} checked={settings.dailyCapMin === c} onChange={() => saveSettings({ dailyCapMin: c })} />
                  <span className={s.num} aria-hidden>
                    {c}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <p className={s.body} style={{ marginTop: 12 }}>
            {usedMin === null ? "Checking today's use…" : `Used today: ${usedMin} of ${settings.dailyCapMin} minutes.`}
          </p>
          <p className={s.fine} style={{ marginTop: 4 }}>
            One warm-up can use at most {SESSION_LIVE_CAP_SEC / 60} live-voice minutes. A ten-minute warm-up uses about eight. This limit is yours: it&apos;s kept in this
            browser and only stops a warm-up from starting here.
            {demo ? " The hosted demo's own limits are kept on its server and apply as well." : ""}
          </p>
        </div>
      </section>

      <section className={`${s.you} ${s.block}`} style={{ flex: 1 }}>
        <div className={s.col}>
          <h2 className={s.label} style={{ paddingTop: 22 }}>
            You
          </h2>
          <div className={s.setting}>
            <Toggle label="Round chime" hint="A soft chime at the start, between rounds and at the end. No other sounds." checked={settings.chimes} onChange={(v) => saveSettings({ chimes: v })} />
          </div>
          <div className={s.setting}>
            <Toggle
              label="Save the score for later"
              hint="Keep the Warm-up score out of sight until your event has started."
              checked={settings.hideScore}
              onChange={(v) => saveSettings({ hideScore: v })}
            />
          </div>
          <div className={s.setting}>
            <Toggle
              label="Proof mode"
              hint="Adds a one-minute number check before and after each warm-up, and lets you run rest sessions to compare. It shows your own numbers; it doesn't claim the warm-up works."
              checked={settings.proof}
              onChange={(v) => saveSettings({ proof: v })}
            />
          </div>
          <div className={s.setting}>
            <h3>Your data</h3>
            <p className={s.fine}>
              <strong>On this device:</strong> each session (timings, scores, transcript and the key points you started it with), and the questions written from your
              material (the last 20). What you type on Home stays in that tab until you close it. The download holds numbers only, never your words.
            </p>
            <p className={s.fine} style={{ marginTop: 8 }}>
              <strong>Sent to OpenAI</strong>, because a warm-up can&apos;t work without it:
            </p>
            <ul className={s.plainList}>
              <li>Your voice, while your partner is listening. Nothing is sent before the first round or while it&apos;s muted.</li>
              <li>Short recordings from the drills and number checks, to turn them into text.</li>
              <li>The material you paste, a moment after you paste it, to suggest key points and write the questions.</li>
              <li>Your key points and those questions, as your partner&apos;s instructions during the session.</li>
              <li>What you named in a sprint, and what you said in Lock in, as text, for a yes or no on each.</li>
              <li>In budget mode: a recording of each turn, and the recent conversation as text.</li>
            </ul>
            <p className={s.fine}>
              <strong>Counted:</strong> Vocal Warmup&apos;s server keeps none of this. To enforce its limits it counts requests per visitor by a keyed hash of the address and the
              date, never the address. Your daily live-voice limit above is counted on this device.
            </p>
            <div className={s.rowWrap} style={{ marginTop: 6 }}>
              <button className={s.outline} onClick={() => void downloadNumbers()}>
                Download my numbers
              </button>
              {!confirm ? (
                <button className={s.outline} onClick={() => setConfirm(true)}>
                  Delete my data
                </button>
              ) : (
                <>
                  <button
                    className={`${s.outline} ${s.pillOn}`}
                    onClick={() => {
                      void deleteAll().then(() => {
                        resetSettings();
                        setConfirm(false);
                        setUsedMin(0);
                        setDone("Everything on this device is deleted.");
                      });
                    }}
                  >
                    Yes, delete everything
                  </button>
                  <button className={s.outline} onClick={() => setConfirm(false)}>
                    Keep it
                  </button>
                </>
              )}
            </div>
            <p className={s.body} role="status" aria-live="polite">
              {confirm ? "This removes your sessions, baselines, saved material and settings from this device. It can't be undone." : (done ?? "")}
            </p>
          </div>
          <p className={s.fine} style={{ paddingTop: 12 }}>
            Motion follows your device&apos;s reduced-motion setting.
          </p>
        </div>
      </section>
    </main>
  );
}
