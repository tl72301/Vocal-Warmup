/**
 * The look of a warm-up, as the person chose it: the two fields' colours, how
 * the edge between them moves, and the sound of the round chime. Three choices,
 * one for each thing the design is made of. Every one has a default, none is
 * asked for before a warm-up, and all of it stays on this device.
 *
 * The colours themselves live in app/globals.css (one block per palette, on a
 * `data-palette` attribute); this file only names them.
 */

/**
 * Where the settings are saved on the device (lib/settings.ts reads and writes it). Named here,
 * in a file without React, so the page's head script can be written on the server.
 * Keeps the name from before the rename to Vocal Warmup: a new key would lose saved settings.
 */
export const SETTINGS_KEY = "on-deck:settings";

export const PALETTES = ["violet", "lagoon", "berry", "clay", "night"] as const;
export type Palette = (typeof PALETTES)[number];
export const DEFAULT_PALETTE: Palette = "violet";

export const PALETTE_NAMES: Record<Palette, string> = {
  violet: "Violet and peach",
  lagoon: "Lagoon and sand",
  berry: "Berry and mint",
  clay: "Clay and sky",
  night: "Night, for dim rooms",
};

export const EDGES = ["ripple", "stitch", "swell"] as const;
export type EdgeStyle = (typeof EDGES)[number];
export const DEFAULT_EDGE: EdgeStyle = "ripple";

export const EDGE_NAMES: Record<EdgeStyle, string> = { ripple: "Ripple", stitch: "Stitch", swell: "Swell" };
export const EDGE_HINTS: Record<EdgeStyle, string> = {
  ripple: "Quick ripples that follow the voice.",
  stitch: "A row of stitches that rise with the voice.",
  swell: "One slow swell: the calmest of the three.",
};

export const CHIME_TONES = ["bell", "wood", "glass"] as const;
export type ChimeTone = (typeof CHIME_TONES)[number];
export const DEFAULT_CHIME_TONE: ChimeTone = "bell";

export const CHIME_NAMES: Record<ChimeTone, string> = { bell: "Bell", wood: "Wood", glass: "Glass" };

export function isPalette(v: unknown): v is Palette {
  return (PALETTES as readonly unknown[]).includes(v);
}

/**
 * Runs in the page's head, before anything is painted: a saved palette is on the
 * document before its first frame, so nobody sees the default colours flash by.
 * Plain ES5 in a string, because it runs before any bundle. Reads the same
 * localStorage entry as lib/settings.ts.
 */
export function lookBootScript(): string {
  return `try{var p=JSON.parse(localStorage.getItem(${JSON.stringify(SETTINGS_KEY)})||"{}").palette;if(${JSON.stringify(PALETTES)}.indexOf(p)>0)document.documentElement.setAttribute("data-palette",p)}catch(e){}`;
}

/** Put a palette on the document, and tell the browser's own chrome (the address bar on a phone) the partner's colour. */
export function applyPalette(palette: Palette, doc: Document = document): void {
  const root = doc.documentElement;
  if (palette === DEFAULT_PALETTE) root.removeAttribute("data-palette");
  else root.setAttribute("data-palette", palette);
  const colour = doc.defaultView?.getComputedStyle(root).getPropertyValue("--partner").trim();
  if (!colour) return;
  let meta = doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = doc.createElement("meta");
    meta.name = "theme-color";
    doc.head.appendChild(meta);
  }
  meta.content = colour;
}

/**
 * Two made-up voices taking turns, for the preview in Settings: [partner, you]
 * as 0–1 levels at `t` seconds. The partner speaks, a beat, you answer, a beat.
 */
export function demoLevels(t: number): [number, number] {
  const at = ((t % 5.2) + 5.2) % 5.2;
  const voice = (from: number, to: number) => {
    if (at < from || at > to) return 0.03;
    const rise = Math.min(1, (at - from) / 0.25, (to - at) / 0.25);
    return 0.03 + rise * (0.32 + 0.65 * (0.5 + 0.5 * Math.sin(at * 7.3)) * (0.7 + 0.3 * Math.sin(at * 2.1)));
  };
  return [voice(0.1, 2.3), voice(2.8, 5)];
}
