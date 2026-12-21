import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { edgePath, stitchPath, swellPath, wavePath } from "@/components/seam/Edge";
import { CHIME_NAMES, CHIME_TONES, EDGES, EDGE_HINTS, EDGE_NAMES, PALETTES, PALETTE_NAMES, SETTINGS_KEY, applyPalette, demoLevels, lookBootScript } from "@/lib/look";
import { DEFAULT_SETTINGS, sanitize } from "@/lib/settings";
import { TONES } from "@/lib/sound/chime";

// The palettes as the browser gets them: read from the stylesheet, so the check can't drift from the page.
const css = readFileSync(resolve(__dirname, "../../app/globals.css"), "utf8");
const seam = readFileSync(resolve(__dirname, "../../components/seam/seam.module.css"), "utf8");

type Rgb = [number, number, number];
const TOKENS = ["partner", "yours", "light", "ink"] as const;

function paletteFromCss(name: string): Record<(typeof TOKENS)[number], Rgb> {
  const block = new RegExp(`\\[data-palette="${name}"\\]\\s*\\{([^}]*)\\}`).exec(css);
  if (!block) throw new Error(`no [data-palette="${name}"] block in globals.css`);
  const out = {} as Record<(typeof TOKENS)[number], Rgb>;
  for (const t of TOKENS) {
    const m = new RegExp(`--${t}:\\s*#([0-9a-f]{6})\\s*;`, "i").exec(block[1]);
    if (!m) throw new Error(`${name}: --${t} missing`);
    out[t] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) as Rgb;
  }
  return out;
}

const WHITE: Rgb = [255, 255, 255];
const lum = (c: Rgb) => {
  const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
};
/** WCAG contrast ratio. */
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** Text at `alpha` over a field: what a faded line of text ends up as. */
const over = (fg: Rgb, bg: Rgb, alpha: number): Rgb => fg.map((v, i) => v * alpha + bg[i] * (1 - alpha)) as Rgb;

describe("the look: a saved choice", () => {
  it("is violet and peach, ripples and the bell unless the person chose otherwise", () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ palette: "violet", edge: "ripple", chimeTone: "bell", chimes: true });
    expect(PALETTES[0]).toBe("violet");
  });

  it("settings saved before there was a look keep everything and get the defaults", () => {
    const old = { voice: "vesper", captions: true, chimes: false, hideScore: false, dailyCapMin: 40, budget: true, proof: true };
    expect(sanitize(old)).toEqual({ ...old, palette: "violet", edge: "ripple", chimeTone: "bell" });
  });

  it("keeps a valid choice and drops anything it doesn't know", () => {
    expect(sanitize({ palette: "night", edge: "swell", chimeTone: "glass" })).toMatchObject({ palette: "night", edge: "swell", chimeTone: "glass" });
    expect(sanitize({ palette: "cobalt", edge: "zigzag", chimeTone: "gong" })).toMatchObject({ palette: "violet", edge: "ripple", chimeTone: "bell" });
    expect(sanitize({ palette: 3, edge: null, chimeTone: {} })).toMatchObject({ palette: "violet", edge: "ripple", chimeTone: "bell" });
  });

  it("every choice has a name to show and to read out", () => {
    for (const p of PALETTES) expect(PALETTE_NAMES[p].length).toBeGreaterThan(3);
    for (const e of EDGES) {
      expect(EDGE_NAMES[e].length).toBeGreaterThan(3);
      expect(EDGE_HINTS[e]).toMatch(/\.$/);
    }
    for (const c of CHIME_TONES) expect(CHIME_NAMES[c].length).toBeGreaterThan(3);
  });

  it("stays a handful of choices: five colour pairs, three edges, three chimes", () => {
    expect(PALETTES).toHaveLength(5);
    expect(EDGES).toHaveLength(3);
    expect(CHIME_TONES).toHaveLength(3);
  });
});

describe("the look: every palette holds the design's contrast", () => {
  const base = paletteFromCss("violet");

  it("the default is still violet and peach, on the document itself", () => {
    expect(css).toMatch(/:root,\s*\[data-palette="violet"\]\s*\{/);
    expect(base.partner).toEqual([0x5a, 0x2c, 0xff]);
    expect(base.yours).toEqual([0xff, 0xcd, 0xb4]);
  });

  it("the stylesheet has a block for every palette, and no palette nobody can pick", () => {
    const inCss = [...css.matchAll(/\[data-palette="([a-z]+)"\]/g)].map((m) => m[1]);
    expect([...new Set(inCss)].sort()).toEqual([...PALETTES].sort());
  });

  for (const name of PALETTES) {
    describe(name, () => {
      const p = paletteFromCss(name);

      it("white text on the partner's field, full and faded, reads at least as well as on violet", () => {
        expect(contrast(WHITE, p.partner)).toBeGreaterThanOrEqual(contrast(WHITE, base.partner));
        expect(contrast(WHITE, p.partner)).toBeGreaterThanOrEqual(4.5);
        // Secondary lines are white at about 80%.
        expect(contrast(over(WHITE, p.partner, 0.8), p.partner)).toBeGreaterThanOrEqual(4.5);
      });

      it("a selected pill (the partner's colour on white) reads", () => {
        expect(contrast(p.partner, WHITE)).toBeGreaterThanOrEqual(4.5);
      });

      it("ink reads on the person's field and on the band, full and faded", () => {
        expect(contrast(p.ink, p.yours)).toBeGreaterThanOrEqual(7);
        expect(contrast(p.ink, p.light)).toBeGreaterThanOrEqual(7);
        // The faintest sentences are ink at about 82%.
        expect(contrast(over(p.ink, p.yours, 0.82), p.yours)).toBeGreaterThanOrEqual(7);
        expect(contrast(over(p.ink, p.light, 0.82), p.light)).toBeGreaterThanOrEqual(7);
      });

      it("placeholder text (ink at 62%) is no fainter than on peach", () => {
        const floor = contrast(over(base.ink, base.yours, 0.62), base.yours);
        expect(contrast(over(p.ink, p.yours, 0.62), p.yours)).toBeGreaterThanOrEqual(floor);
        expect(contrast(over(p.ink, p.light, 0.62), p.light)).toBeGreaterThanOrEqual(4.5);
      });

      it("the main button (the field's colour on ink) reads", () => {
        expect(contrast(p.yours, p.ink)).toBeGreaterThanOrEqual(7);
        expect(contrast(p.light, p.ink)).toBeGreaterThanOrEqual(7);
      });

      it("the two fields and the band are three different things to the eye", () => {
        expect(contrast(p.partner, p.light)).toBeGreaterThanOrEqual(2);
        expect(contrast(p.yours, p.light)).toBeGreaterThanOrEqual(1.2);
        expect(contrast(p.partner, p.yours)).toBeGreaterThanOrEqual(1.4);
      });
    });
  }

  it("the styles take their ink from the palette: no ink colour is written out", () => {
    expect(seam).not.toMatch(/21,\s*18,\s*43/);
    expect(seam).not.toMatch(/#15122b/i);
    expect(seam).not.toMatch(/#5a2cff|#ffcdb4|#fffaf3/i);
  });
});

describe("the look: applied before the first paint", () => {
  function boot(stored: string | null | Error): string | null {
    let attr: string | null = null;
    const localStorage = {
      getItem(key: string) {
        if (stored instanceof Error) throw stored;
        return key === SETTINGS_KEY ? stored : null;
      },
    };
    const document = { documentElement: { setAttribute: (k: string, v: string) => (attr = `${k}=${v}`) } };
    new Function("localStorage", "document", lookBootScript())(localStorage, document);
    return attr;
  }

  it("puts a saved palette on the document", () => {
    expect(boot(JSON.stringify({ palette: "berry" }))).toBe("data-palette=berry");
    expect(boot(JSON.stringify({ voice: "marin", palette: "night", edge: "swell" }))).toBe("data-palette=night");
  });

  it("leaves the default alone: nothing saved, violet saved, or something it doesn't know", () => {
    expect(boot(null)).toBeNull();
    expect(boot("{}")).toBeNull();
    expect(boot(JSON.stringify({ palette: "violet" }))).toBeNull();
    expect(boot(JSON.stringify({ palette: "cobalt" }))).toBeNull();
    expect(boot(JSON.stringify({ palette: '"><script>' }))).toBeNull();
  });

  it("never stops the page: broken storage or a blocked one is the default", () => {
    expect(boot("not json")).toBeNull();
    expect(boot("null")).toBeNull();
    expect(boot(new Error("storage is blocked"))).toBeNull();
  });

  it("is one short line with nothing from the saved value written into it", () => {
    const script = lookBootScript();
    expect(script.length).toBeLessThan(300);
    expect(script).not.toMatch(/</);
  });

  function fakeDoc(partner: string) {
    const attrs = new Map<string, string>();
    const metas: { name: string; content: string }[] = [];
    const doc = {
      documentElement: {
        setAttribute: (k: string, v: string) => void attrs.set(k, v),
        removeAttribute: (k: string) => void attrs.delete(k),
      },
      defaultView: { getComputedStyle: () => ({ getPropertyValue: () => ` ${partner} ` }) },
      querySelector: () => metas[0] ?? null,
      createElement: () => ({ name: "", content: "" }),
      head: { appendChild: (m: { name: string; content: string }) => void metas.push(m) },
    };
    return { doc: doc as unknown as Document, attrs, metas };
  }

  it("a change in Settings moves the document and the browser's own bar to the new colour", () => {
    const { doc, attrs, metas } = fakeDoc("#00606e");
    applyPalette("lagoon", doc);
    expect(attrs.get("data-palette")).toBe("lagoon");
    expect(metas).toEqual([{ name: "theme-color", content: "#00606e" }]);
    applyPalette("violet", doc);
    expect(attrs.has("data-palette")).toBe(false);
    expect(metas).toHaveLength(1);
  });
});

describe("the look: the edge", () => {
  const ys = (d: string) => [...d.matchAll(/L[\d.]+ ([\d.]+)/g)].map((m) => Number(m[1]));

  for (const style of EDGES) {
    it(`${style}: stays inside its box at any loudness, and keeps its hairline at rest`, () => {
      for (const t of [0, 0.37, 1.9, 12.4, 301.2]) {
        for (const amp of [0, 0.6, 11, 20]) {
          for (const down of [true, false]) {
            const d = edgePath(style, amp, t, down, down ? 0 : 1.7);
            expect(d.startsWith(down ? "M0 0" : "M0 28")).toBe(true);
            expect(d.endsWith("Z")).toBe(true);
            // The closing corner sits on the field's own side; everything before it is the edge.
            const edge = ys(d).slice(0, -1);
            expect(Math.min(...edge)).toBeGreaterThanOrEqual(down ? 1.5 - 1e-6 : 28 - 1.5 - 20 - 1e-6);
            expect(Math.max(...edge)).toBeLessThanOrEqual(down ? 1.5 + 20 + 1e-6 : 28 - 1.5 + 1e-6);
          }
        }
      }
    });

    it(`${style}: reaches further when the voice is louder`, () => {
      const reach = (amp: number) => Math.max(...ys(edgePath(style, amp, 0.9, true, 0)).slice(0, -1));
      expect(reach(11)).toBeGreaterThan(reach(0.6) + 3);
      expect(reach(20)).toBeGreaterThan(reach(11) + 3);
    });
  }

  it("the three are the same quiet line at rest and three different shapes in speech", () => {
    const rest = EDGES.map((e) => edgePath(e, 0, 0.9, true, 0).replace(/\s+/g, " "));
    for (const d of rest) expect(new Set(ys(d).slice(0, -1))).toEqual(new Set([1.5]));
    // While nobody speaks the edge idles at a fraction of a pixel: no style shows a pattern then.
    for (const e of EDGES) expect(Math.max(...ys(edgePath(e, 0.6, 0.9, true, 0)).slice(0, -1))).toBeLessThan(2.2);
    const speaking = EDGES.map((e) => edgePath(e, 11, 0.9, true, 0));
    expect(new Set(speaking).size).toBe(3);
  });

  it("ripple is the wave it always was", () => {
    expect(edgePath("ripple", 11, 0.9, true, 0)).toBe(wavePath(11, 0.9, true, 0));
  });

  it("stitch touches down between its fifteen stitches", () => {
    const d = stitchPath(20, 0.4, true, 0);
    // Without the closing corner (the last point).
    const pts = [...d.matchAll(/L(\d+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]).slice(0, -1);
    const cusps = pts.filter(([x]) => x % 26 === 0);
    expect(cusps).toHaveLength(16);
    for (const [, y] of cusps) expect(y).toBeCloseTo(1.5, 5);
  });

  it("swell has one crest and never drops to the line while someone speaks", () => {
    const y = ys(swellPath(20, 3, true, 0)).slice(0, -1);
    expect(Math.min(...y)).toBeGreaterThan(1.5 + 4);
    const peaks = y.filter((v, i) => i > 0 && i < y.length - 1 && v > y[i - 1] && v >= y[i + 1]);
    expect(peaks.length).toBeLessThanOrEqual(1);
  });
});

describe("the look: the preview's two voices", () => {
  it("take turns, with a beat between them, and never talk over each other", () => {
    let partner = 0;
    let you = 0;
    let quiet = 0;
    for (let t = 0; t < 20.8; t += 0.02) {
      const [a, b] = demoLevels(t);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(1);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThanOrEqual(1);
      expect(a > 0.2 && b > 0.2).toBe(false);
      if (a > 0.2) partner++;
      else if (b > 0.2) you++;
      else quiet++;
    }
    expect(partner).toBeGreaterThan(300);
    expect(you).toBeGreaterThan(300);
    expect(quiet).toBeGreaterThan(100);
  });
});

describe("the look: the chime", () => {
  it("every tone is as soft as the bell: no louder at its peak", () => {
    const peak = (tone: (typeof CHIME_TONES)[number]) => TONES[tone].gain * TONES[tone].partials.reduce((a, [, amp]) => a + amp, 0);
    for (const tone of CHIME_TONES) {
      expect(peak(tone)).toBeLessThanOrEqual(peak("bell") * 1.2);
      expect(peak(tone) * 0.16).toBeLessThan(0.3);
      expect(TONES[tone].decay).toBeLessThanOrEqual(2.5);
      expect(TONES[tone].attack).toBeGreaterThan(0);
    }
  });

  it("the bell is the chime the app has always had", () => {
    expect(TONES.bell).toEqual({ partials: [[1, 1], [2.01, 0.28], [3.02, 0.08]], attack: 0.012, decay: 1.6, gain: 1, octave: 0 });
  });
});
