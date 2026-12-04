"use client";

import { decodeHtmlEntities } from "@/lib/html-entities";
import { useState, useEffect, useLayoutEffect, useRef, Fragment } from "react";
import { getTickerSlotEnd } from "@/lib/ticker-schedule";
import { isOlympicDiscipline } from "@/lib/olympic-disciplines";

export type ScheduleSlot = {
  id: number;
  disciplineCode: string;
  stage: string;
  category: string;
  startTime: string; // ISO string (UTC)
  endTime: string | null;
  /** Stavka van takmičenja (trening, ceremonija, sastanak...): `stage` je njena vrsta, `title` naziv iz satnice. */
  extra?: boolean;
  title?: string;
};

export type ScheduleExtra = {
  id: number;
  kind: "training" | "ceremony" | "other";
  title: string;
  disciplineCode: string | null;
  startTime: string;
  endTime: string | null;
};

type Props = {
  slots: ScheduleSlot[];
  /** Treninzi, ceremonije i ostalo; prikazuju se na zahtev. */
  extras?: ScheduleExtra[];
  locale: string;
  timezone: string; // IANA timezone of the venue, e.g. "Asia/Shanghai"
};

const STAGE_LABELS: Record<string, Record<string, string>> = {
  sr: {
    qual: "Kvalifikacije",
    qual_rapid: "Brza faza",
    qual_precision: "Precizna faza",
    elimination: "Eliminacije",
    final: "Finale",
    training: "Trening",
    ceremony: "Ceremonija",
    other: "Ostalo",
  },
  en: {
    qual: "Qualification",
    qual_rapid: "Rapid",
    qual_precision: "Precision",
    elimination: "Elimination",
    final: "Final",
    training: "Training",
    ceremony: "Ceremony",
    other: "Other",
  },
};

const CATEGORY_SHORT: Record<string, Record<string, string>> = {
  sr: { junior: "Jun.", youth: "Om.", cadet: "Kad." },
  en: { junior: "Jun.", youth: "U18", cadet: "U16" },
};

function fmtCountdown(ms: number, locale: string): string {
  if (ms <= 0) return "";
  const totalMins = Math.floor(ms / 60_000);
  const h = Math.floor(totalMins / 60);
  const min = totalMins % 60;
  const d = Math.floor(h / 24);
  const hRem = h % 24;
  const pre = locale === "sr" ? "za " : "in ";
  if (d > 0) return hRem > 0 ? `${pre}${d}d ${hRem}h` : `${pre}${d}d`;
  if (h > 0) return min > 0 ? `${pre}${h}h ${min}min` : `${pre}${h}h`;
  return `${pre}${totalMins}min`;
}

function slotStatus(slot: ScheduleSlot, now: Date): "active" | "imminent" | "upcoming" | "past" | "future" {
  const start = new Date(slot.startTime);
  if (start > now) {
    const diff = start.getTime() - now.getTime();
    if (diff < 60 * 60 * 1000) return "imminent";
    if (diff < 2 * 60 * 60 * 1000) return "upcoming";
    return "future";
  }
  const end = getTickerSlotEnd({
    discCode: slot.disciplineCode,
    stage: slot.stage,
    startTime: start,
    endTime: slot.endTime ? new Date(slot.endTime) : null,
  });
  if (end == null) return "past"; // unknown discipline/stage, no endTime → treat as past
  return end >= now ? "active" : "past";
}

function fmtTime(iso: string, timezone?: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    ...(timezone ? { timeZone: timezone } : {}),
  });
}

function tzDiff(iso: string, venueTimezone: string): string {
  const d = new Date(iso);
  const browserOffset = -d.getTimezoneOffset(); // minutes east of UTC
  const venueFmt = new Intl.DateTimeFormat("en", {
    timeZone: venueTimezone,
    timeZoneName: "shortOffset",
  }).formatToParts(d);
  const offsetStr = venueFmt.find((p) => p.type === "timeZoneName")?.value ?? "";
  const m = offsetStr.match(/GMT([+-])(\d+)(?::(\d+))?/);
  if (!m) return "";
  const sign = m[1] === "+" ? 1 : -1;
  const venueOffset = sign * (parseInt(m[2]) * 60 + parseInt(m[3] ?? "0"));
  const diffMin = venueOffset - browserOffset;
  if (diffMin === 0) return "";
  const h = Math.floor(Math.abs(diffMin) / 60);
  const min = Math.abs(diffMin) % 60;
  const prefix = diffMin > 0 ? "+" : "−";
  return min === 0 ? `${prefix}${h}h` : `${prefix}${h}h${min}m`;
}

/** Returns true when venue timezone differs from browser timezone at the given moment. */
function venueDiffersFromBrowser(iso: string, venueTimezone: string): boolean {
  const d = new Date(iso);
  const browserOffset = -d.getTimezoneOffset(); // minutes east of UTC
  const venueFmt = new Intl.DateTimeFormat("en", {
    timeZone: venueTimezone,
    timeZoneName: "shortOffset",
  }).formatToParts(d);
  const offsetStr = venueFmt.find((p) => p.type === "timeZoneName")?.value ?? ""; // "GMT+8"
  const m = offsetStr.match(/GMT([+-])(\d+)(?::(\d+))?/);
  if (!m) return false;
  const sign = m[1] === "+" ? 1 : -1;
  const venueOffset = sign * (parseInt(m[2]) * 60 + parseInt(m[3] ?? "0"));
  return browserOffset !== venueOffset;
}

function localDateKey(iso: string, timezone?: string): string {
  if (timezone) {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    return fmt.format(new Date(iso)); // "YYYY-MM-DD"
  }
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function fmtPillDate(key: string, locale: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(locale === "sr" ? "sr-Latn-RS" : "en-GB", {
    weekday: "short",
    day: "numeric",
  });
}

/** Današnji datum; sa timezone-om (zona takmičenja) isti je za svakog posetioca. */
export function todayKey(timezone?: string): string {
  return localDateKey(new Date().toISOString(), timezone);
}

function pickDefaultDay(dateKeys: string[], byDate: Map<string, ScheduleSlot[]>, now: Date, timezone?: string): string {
  // Prefer first day with active or upcoming slot
  for (const dk of dateKeys) {
    if (byDate.get(dk)!.some((s) => {
      const st = slotStatus(s, now);
      return st === "active" || st === "imminent" || st === "upcoming";
    })) return dk;
  }
  // Else today if it's in the list
  const today = todayKey(timezone);
  if (dateKeys.includes(today)) return today;
  // Else first future day
  for (const dk of dateKeys) {
    if (dk >= today) return dk;
  }
  // Else last day (all past)
  return dateKeys[dateKeys.length - 1];
}

export function ScheduleSection({ slots: allSlots, extras: allExtras = [], locale, timezone }: Props) {
  const [now, setNow] = useState<Date>(() => new Date());
  const [showExtras, setShowExtras] = useState(false);
  const [showNonOlympic, setShowNonOlympic] = useState(false);

  // Podrazumevano samo olimpijske discipline; neolimpijske na zahtev. Takmičenje bez ijedne olimpijske discipline
  // prikazuje sve, a prekidača nema.
  const hasOlympic = allSlots.some((s) => isOlympicDiscipline(s.disciplineCode));
  const hasNonOlympic = allSlots.some((s) => !isOlympicDiscipline(s.disciplineCode)) || allExtras.some((x) => x.disciplineCode && !isOlympicDiscipline(x.disciplineCode));
  const filterOn = hasOlympic && !showNonOlympic;
  const slots = filterOn ? allSlots.filter((s) => isOlympicDiscipline(s.disciplineCode)) : allSlots;
  const extras = filterOn ? allExtras.filter((x) => !x.disciplineCode || isOlympicDiscipline(x.disciplineCode)) : allExtras;
  const contentRef = useRef<HTMLDivElement>(null);
  const previewInnerRef = useRef<HTMLDivElement>(null);
  const [wrapHeight, setWrapHeight] = useState<number | "auto">("auto");

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);

  // Stavke van takmičenja ulaze u dane i tabelu samo kad su uključene; preview, "uživo" i sledeći termin gledaju samo termine takmičenja.
  const displaySlots: ScheduleSlot[] = showExtras
    ? [
        ...slots,
        ...extras.map((x): ScheduleSlot => ({ id: -x.id, disciplineCode: x.disciplineCode ?? "", stage: x.kind, category: "senior", startTime: x.startTime, endTime: x.endTime, extra: true, title: x.title ? decodeHtmlEntities(x.title) : x.title })),
      ].sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())
    : slots;

  // Group by venue date
  const dateKeys: string[] = [];
  const byDate = new Map<string, ScheduleSlot[]>();
  for (const slot of displaySlots) {
    const key = localDateKey(slot.startTime, timezone);
    if (!byDate.has(key)) {
      dateKeys.push(key);
      byDate.set(key, []);
    }
    byDate.get(key)!.push(slot);
  }

  // Detect if venue TZ differs from browser (computed once per first slot)
  const showDualTime = slots.length > 0 && venueDiffersFromBrowser(slots[0].startTime, timezone);

  const usePills = dateKeys.length >= 3;

  // Raspored je uvek zatvoren dok ga korisnik ne otvori (i kad je faza u toku).
  const [open, setOpen] = useState(false);
  const [selectedDay, setSelectedDay] = useState(() => pickDefaultDay(dateKeys, byDate, now, timezone));

  // Measure whichever panel (preview or full schedule) is currently visible
  // so the wrapper animates height to it directly, instead of two competing
  // grid-row transitions fighting over layout.
  useLayoutEffect(() => {
    const el = open ? contentRef.current : previewInnerRef.current;
    if (!el) return;
    // offsetTop + offsetHeight (not scrollHeight) so the element's own
    // margin-top (e.g. contentRef's mt-3) is counted — otherwise the wrap
    // is measured a few px short and clips the last row's bottom line.
    const update = () => setWrapHeight(el.offsetTop + el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  // Rani izlaz tek posle svih hook-ova (rules-of-hooks: isti redosled u svakom renderu).
  if (allSlots.length === 0) return null;

  const lang = STAGE_LABELS[locale] ?? STAGE_LABELS.en;
  const catShort = CATEGORY_SHORT[locale] ?? CATEGORY_SHORT.en;
  const liveCount = slots.filter((s) => slotStatus(s, now) === "active").length;
  const title = locale === "sr" ? "Satnica" : "Schedule";

  const activeSlot = slots.find((s) => slotStatus(s, now) === "active");
  const nextSlot = activeSlot
    ? null
    : slots
        .filter((s) => {
          const st = slotStatus(s, now);
          return st === "imminent" || st === "upcoming" || st === "future";
        })
        .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())[0] ?? null;
  const isImminent = !activeSlot && !!nextSlot && slotStatus(nextSlot, now) === "imminent";

  // Izabrani dan može da nestane kad se promeni filter: tada važi podrazumevani dan.
  const activeDay = dateKeys.includes(selectedDay) ? selectedDay : pickDefaultDay(dateKeys, byDate, now, timezone);
  const visibleDays = usePills ? [activeDay] : dateKeys;

  // Collapsed preview: next 2-3 upcoming slots across all days (spills into the
  // next day once today runs out); only falls back to past slots when the
  // whole competition is over and there's nothing upcoming left at all.
  const allByTime = slots.slice().sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
  const upcoming = allByTime.filter((s) => slotStatus(s, now) !== "past");
  const previewSlots = upcoming.length > 0 ? upcoming.slice(0, 3) : allByTime.slice(-3);
  const previewDayKey = previewSlots.length > 0 ? localDateKey(previewSlots[0].startTime, timezone) : null;

  const renderSlotRow = (slot: ScheduleSlot) => {
    const st = slotStatus(slot, now);
    const stageLabel = lang[slot.stage] ?? slot.stage;
    const catLabel = slot.category !== "senior" ? catShort[slot.category] ?? slot.category : null;

    const isExtra = slot.extra === true;
    // Trening nosi disciplinu u koloni discipline, a ostalo (ceremonija, sastanak...) svoj naziv iz satnice.
    const extraLabel = isExtra ? (slot.stage === "training" && slot.disciplineCode ? stageLabel : slot.title ?? stageLabel) : null;

    return (
      <tr key={slot.id} style={{ opacity: st === "past" ? 0.45 : isExtra ? 0.8 : 1 }}>
        <td className="w-5 py-1 pr-2 align-middle">
          <span className="flex items-center justify-center w-4">
            {st === "active" ? (
              <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" style={{ animation: "pulse-dot 1.8s ease-in-out infinite" }} />
            ) : st === "imminent" ? (
              <span className="w-1.5 h-1.5 rounded-full bg-yellow-400 shrink-0" style={{ animation: "pulse-dot 1.8s ease-in-out infinite" }} />
            ) : st === "upcoming" ? (
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--ink)] shrink-0" />
            ) : st === "past" ? (
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--subtle)] shrink-0" />
            ) : (
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--border-strong)] shrink-0" />
            )}
          </span>
        </td>
        <td className="py-1 pr-4 align-top whitespace-nowrap font-[family-name:var(--font-jetbrains-mono)] text-xs tabular-nums">
          <div className="flex items-baseline gap-1 text-[var(--ink)]">
            {fmtTime(slot.startTime)}
            {slot.endTime && (
              <span className="text-[var(--subtle)]">– {fmtTime(slot.endTime)}</span>
            )}
          </div>
          {showDualTime && (
            <div className="flex items-baseline gap-1 text-[0.68rem] text-[var(--subtle)] leading-tight mt-0.5">
              {fmtTime(slot.startTime, timezone)}
              {slot.endTime && <span>– {fmtTime(slot.endTime, timezone)}</span>}
              <span className="opacity-70">{tzDiff(slot.startTime, timezone)}</span>
            </div>
          )}
        </td>
        <td className="py-1 pr-4 align-middle whitespace-nowrap font-[family-name:var(--font-barlow-condensed)] font-bold uppercase text-[var(--ink)] tracking-wide">
          {slot.disciplineCode}
        </td>
        <td className="py-1 align-middle text-[var(--muted)] text-xs">
          {isExtra ? (
            <span className="italic">{extraLabel}</span>
          ) : (
            <>
              {stageLabel}
              {catLabel && <span className="ml-1.5 text-[var(--subtle)]">{catLabel}</span>}
            </>
          )}
          {st === "imminent" && (() => {
            const ms = new Date(slot.startTime).getTime() - now.getTime();
            const cd = fmtCountdown(ms, locale);
            return cd ? <span className="text-[var(--subtle)] ml-1.5">· {cd}</span> : null;
          })()}
        </td>
      </tr>
    );
  };

  return (
    <section className="mb-8">
      {/* Trigger */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-3 w-full text-left group mb-0"
        aria-expanded={open}
      >
        <div className="flex items-center gap-2.5">
          <h2
            className="font-[family-name:var(--font-barlow-condensed)] font-bold uppercase tracking-tight text-[var(--ink)] m-0 leading-none"
            style={{ fontSize: "1.25rem", letterSpacing: "-0.02em" }}
          >
            {title}
          </h2>

          <span className="self-center text-[var(--subtle)] group-hover:text-[var(--muted)] transition-colors shrink-0">
            <svg
              width="14"
              height="14"
              viewBox="0 0 14 14"
              fill="none"
              aria-hidden="true"
              style={{
                transform: open ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 200ms ease",
              }}
            >
              <path d="M2.5 5l4.5 4 4.5-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>

          {liveCount > 0 && (
            <span className="flex items-center gap-1.5 text-[0.68rem] font-semibold font-[family-name:var(--font-barlow-condensed)] uppercase tracking-wide text-[var(--ink)] bg-[var(--surface-2)] px-2 py-0.5 rounded-sm">
              <span
                className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0"
                style={{ animation: "pulse-dot 1.8s ease-in-out infinite" }}
              />
              {locale === "sr" ? "Uživo" : "Live"}
            </span>
          )}

          {isImminent && (
            <span className="flex items-center gap-1.5 text-[0.68rem] font-semibold font-[family-name:var(--font-barlow-condensed)] uppercase tracking-wide text-[var(--ink)] bg-[var(--surface-2)] px-2 py-0.5 rounded-sm">
              <span
                className="w-1.5 h-1.5 rounded-full bg-yellow-400 shrink-0"
                style={{ animation: "pulse-dot 1.8s ease-in-out infinite" }}
              />
              {locale === "sr" ? "Uskoro" : "Soon"}
            </span>
          )}
        </div>
      </button>

      {/* Preview and full schedule occupy the same box and cross-fade;
          the wrapper's measured height is the only thing that animates,
          so the two states can't fight each other into a lopsided grow. */}
      <div
        className="schedule-anim-wrap"
        style={{
          position: "relative",
          overflow: "hidden",
          height: wrapHeight,
          transition: "height 240ms cubic-bezier(0.33, 1, 0.68, 1)",
        }}
      >
        {previewSlots.length > 0 && (
          <div
            ref={previewInnerRef}
            className="pt-3"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              opacity: open ? 0 : 1,
              transition: "opacity 140ms ease",
              pointerEvents: open ? "none" : "auto",
            }}
          >
            {dateKeys.length > 1 && previewDayKey && (
              <div className="mb-2 text-sm font-bold font-[family-name:var(--font-barlow-condensed)] uppercase tracking-wide text-[var(--muted)]">
                {previewDayKey === todayKey(timezone)
                  ? (locale === "sr" ? "Danas" : "Today")
                  : fmtPillDate(previewDayKey, locale)}
              </div>
            )}
            <table className="border-collapse text-sm">
              <tbody>{previewSlots.map(renderSlotRow)}</tbody>
            </table>
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="mt-2 text-[0.68rem] font-semibold font-[family-name:var(--font-barlow-condensed)] uppercase tracking-wide text-[var(--subtle)] hover:text-[var(--muted)] transition-colors"
            >
              {locale === "sr" ? "Ceo raspored →" : "Full schedule →"}
            </button>
          </div>
        )}

        <div
          ref={contentRef}
          className="pt-4 border-t border-[var(--border)] mt-3"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            opacity: open ? 1 : 0,
            transition: open ? "opacity 200ms ease 80ms" : "opacity 100ms ease",
            pointerEvents: open ? "auto" : "none",
          }}
        >

            {/* Filteri: treninzi i ostalo, neolimpijske discipline (na zahtev) */}
            {(allExtras.length > 0 || (hasOlympic && hasNonOlympic)) && (
              <div className="mb-3 flex flex-wrap gap-1.5">
                {allExtras.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={showExtras}
                    onClick={(e) => { e.stopPropagation(); setShowExtras((v) => !v); }}
                    className="flex items-center gap-2 rounded-sm px-2.5 py-1 text-xs font-semibold font-[family-name:var(--font-barlow-condensed)] uppercase tracking-wide transition-colors"
                    style={{ background: showExtras ? "var(--ink)" : "var(--surface-2)", color: showExtras ? "var(--surface)" : "var(--muted)" }}
                  >
                    <span aria-hidden="true" className="flex h-3 w-3 items-center justify-center rounded-[2px] border border-current text-[0.6rem] leading-none">{showExtras ? "✓" : ""}</span>
                    {locale === "sr" ? "Treninzi i ostalo" : "Training & other"}
                  </button>
                )}
                {hasOlympic && hasNonOlympic && (
                  <button
                    type="button"
                    aria-pressed={showNonOlympic}
                    onClick={(e) => { e.stopPropagation(); setShowNonOlympic((v) => !v); }}
                    className="flex items-center gap-2 rounded-sm px-2.5 py-1 text-xs font-semibold font-[family-name:var(--font-barlow-condensed)] uppercase tracking-wide transition-colors"
                    style={{ background: showNonOlympic ? "var(--ink)" : "var(--surface-2)", color: showNonOlympic ? "var(--surface)" : "var(--muted)" }}
                  >
                    <span aria-hidden="true" className="flex h-3 w-3 items-center justify-center rounded-[2px] border border-current text-[0.6rem] leading-none">{showNonOlympic ? "✓" : ""}</span>
                    {locale === "sr" ? "Neolimpijske discipline" : "Non-Olympic events"}
                  </button>
                )}
              </div>
            )}

            {/* Day selector pills */}
            {usePills && (
              <div className="flex flex-wrap gap-1.5 mb-4">
                {dateKeys.map((dk) => {
                  const daySlots = byDate.get(dk)!;
                  const isSelected = dk === activeDay;
                  const hasActive = daySlots.some((s) => slotStatus(s, now) === "active");
                  const allPast = daySlots.every((s) => slotStatus(s, now) === "past");

                  return (
                    <button
                      key={dk}
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setSelectedDay(dk); }}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-sm text-xs font-semibold font-[family-name:var(--font-barlow-condensed)] uppercase tracking-wide transition-colors"
                      style={{
                        background: isSelected ? "var(--ink)" : "var(--surface-2)",
                        color: isSelected ? "var(--surface)" : allPast ? "var(--subtle)" : "var(--muted)",
                      }}
                    >
                      {hasActive && (
                        <span
                          className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0"
                          style={{ animation: "pulse-dot 1.8s ease-in-out infinite" }}
                        />
                      )}
                      {fmtPillDate(dk, locale)}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Slots table */}
            <table className="border-collapse text-sm">
              <tbody>
                {visibleDays.map((dk, di) => (
                  <Fragment key={dk}>
                    {!usePills && dateKeys.length > 1 && (
                      <tr key={`h-${dk}`}>
                        <td
                          colSpan={4}
                          className="pb-1.5 text-[0.68rem] font-semibold font-[family-name:var(--font-barlow-condensed)] uppercase tracking-wide text-[var(--subtle)]"
                          style={{ paddingTop: di === 0 ? 0 : "1.25rem" }}
                        >
                          {fmtPillDate(dk, locale)}
                        </td>
                      </tr>
                    )}
                    {byDate.get(dk)?.map(renderSlotRow)}
                  </Fragment>
                ))}
              </tbody>
            </table>
        </div>
      </div>

      <style>{`
        @keyframes pulse-dot {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.55; transform: scale(0.75); }
        }
        @media (prefers-reduced-motion: reduce) {
          [style*="pulse-dot"] { animation: none !important; }
          .schedule-anim-wrap, .schedule-anim-wrap * {
            transition: none !important;
          }
        }
      `}</style>
    </section>
  );
}
