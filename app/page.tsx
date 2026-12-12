import { VocalWarmup } from "@/components/session/VocalWarmup";
import { DEMO, LAB } from "@/lib/server/limits";

// Rendered per request, so whether this server is the hosted demo is known before the first paint
// (a slow or failed status request can't show modes and lengths the demo won't run).
export const dynamic = "force-dynamic";

export default function Home() {
  return <VocalWarmup demo={DEMO} lab={LAB} />;
}
