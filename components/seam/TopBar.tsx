import Link from "next/link";
import type { ReactNode } from "react";
import s from "./seam.module.css";

/** The bar at the top of a field: the wordmark on the left, links or a short status on the right. */
export function TopBar({ children, home = false }: { children?: ReactNode; home?: boolean }) {
  return (
    <header className={s.bar}>
      {home ? (
        <span className={s.mark}>Vocal Warmup</span>
      ) : (
        <Link className={s.mark} href="/" aria-label="Vocal Warmup, home">
          Vocal Warmup
        </Link>
      )}
      {children}
    </header>
  );
}
