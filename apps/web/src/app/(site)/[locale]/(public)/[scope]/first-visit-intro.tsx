"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { LocaleSwitcher } from "../components/LocaleSwitcher";

const SEEN_KEY = "sm_intro_seen";

function readSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return true; // storage blocked: never nag on every visit
  }
}

const noopSubscribe = () => () => {};

// First-visit language choice for visitors who don't read Serbian (e.g. arriving
// from the printed flyer QR code), pinned above the homepage's "In focus" block.
// Shown only once: it counts as seen as soon as it appears, so it is gone after
// switching language, navigating away or reloading.
export function FirstVisitIntro() {
  const t = useTranslations("intro");
  // Storage is read once per mount, so marking it seen below doesn't hide the
  // panel the visitor is looking at.
  const [readOnce] = useState(() => {
    let seen: boolean | undefined;
    return () => (seen ??= readSeen());
  });
  // Server render and hydration treat it as seen; the client then reads storage.
  const seen = useSyncExternalStore(noopSubscribe, readOnce, () => true);
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    if (seen) return;
    try {
      localStorage.setItem(SEEN_KEY, "1");
    } catch {}
  }, [seen]);

  if (seen || closed) return null;

  return (
    <section
      aria-labelledby="first-visit-intro-title"
      className="first-visit-intro mb-6 flex items-center justify-between gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2 text-[var(--ink)] sm:px-6"
    >
      <h2 id="first-visit-intro-title" className="text-[0.95rem] font-semibold">{t("title")}</h2>
      <div className="flex items-center gap-1">
        <LocaleSwitcher />
        <button
          type="button"
          onClick={() => setClosed(true)}
          aria-label={t("close")}
          className="-mr-2 flex size-10 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
    </section>
  );
}
