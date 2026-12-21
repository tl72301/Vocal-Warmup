"use client";

import { useEffect } from "react";
import { applyPalette } from "@/lib/look";
import { useSettings } from "@/lib/settings";

/**
 * Keeps the document in the palette chosen in Settings: when it changes here,
 * and when another tab changes it. The first paint is handled before this
 * runs, by the small script in the page's head (lookBootScript).
 */
export function LookSync() {
  const { palette } = useSettings();
  useEffect(() => applyPalette(palette), [palette]);
  return null;
}
