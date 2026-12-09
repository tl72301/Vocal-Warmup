import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Screens } from "@/components/dev/Screens";
import { setting } from "@/lib/setting";

export const dynamic = "force-dynamic";
export const metadata = { title: "Vocal Warmup · Screens" };

/**
 * Every state of every session screen, from fixed data (design review and
 * screenshots). A 404 in production unless the server sets VOCAL_WARMUP_DEV.
 */
export default function ScreensPage() {
  if (process.env.NODE_ENV === "production" && !setting("DEV")) notFound();
  return (
    <Suspense>
      <Screens />
    </Suspense>
  );
}
