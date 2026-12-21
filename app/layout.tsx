import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { LookSync } from "@/components/seam/LookSync";
import { lookBootScript } from "@/lib/look";
import "./globals.css";

// Schibsted Grotesk (SIL Open Font License 1.1), self-hosted so the build never waits on a font server.
const schibsted = localFont({
  src: "./fonts/SchibstedGrotesk-latin-var.woff2",
  variable: "--font-schibsted",
  weight: "400 900",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Vocal Warmup",
  description: "A short voice warm-up for anything that needs your brain and your voice at once. It ends before your moment starts.",
  robots: { index: false },
};

export const viewport: Viewport = {
  themeColor: "#5a2cff",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The palette attribute is set by the head script before React wakes up, so the two may differ here.
    <html lang="en" className={`${schibsted.variable} ${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: lookBootScript() }} />
      </head>
      <body>
        <LookSync />
        {children}
      </body>
    </html>
  );
}
