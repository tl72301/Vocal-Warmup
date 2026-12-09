import { VoiceLab } from "@/components/lab/VoiceLab";
import { notFound } from "next/navigation";
import s from "@/components/lab/lab.module.css";
import { setting } from "@/lib/setting";

export const dynamic = "force-dynamic";
export const metadata = { title: "Vocal Warmup · Voice lab" };

export default function LabPage() {
  // The open-ended lab would spend the shared key: off in production unless VOCAL_WARMUP_LAB=1, never in the demo.
  if (setting("DEMO") === "1" || (process.env.NODE_ENV === "production" && setting("LAB") !== "1")) notFound();
  return (
    <div className={s.theme}>
      <VoiceLab />
    </div>
  );
}
