import { NOC_LIST } from "@shootermarkt/db/noc-list";
import { honorLabel, type CompetitionHonor } from "@/lib/competition-honors";
import { ScopedLink } from "./ScopedLink";

const DISPLAY = "font-[family-name:var(--font-barlow-condensed)]";
const MONO = "font-[family-name:var(--font-jetbrains-mono)]";
// Zlato postoji samo u ovoj ploči — zato deluje posebno. Uvek tamna podloga (i u light i u dark temi).
const GOLD = "#D9B45A";
const PANEL = "oklch(0.15 0.01 250)";
// Svetlo iz gornjeg levog ugla: topli izvor, zraci (conic) koji se lepezasto šire i hladan kontra-odsjaj dole desno.
const LIGHT = [
  "radial-gradient(70% 110% at 0% 0%, rgb(255 214 140 / 0.42), rgb(217 180 90 / 0.14) 38%, transparent 68%)",
  "conic-gradient(from 95deg at 0% 0%, transparent 0deg, rgb(255 226 160 / 0.13) 8deg, transparent 16deg, rgb(255 226 160 / 0.09) 24deg, transparent 33deg, rgb(255 226 160 / 0.11) 44deg, transparent 56deg, rgb(255 226 160 / 0.06) 66deg, transparent 80deg)",
  "radial-gradient(60% 80% at 100% 100%, oklch(0.35 0.06 250 / 0.45), transparent 70%)",
  PANEL,
].join(", ");

type Props = {
  honors: CompetitionHonor[];
  locale: string;
  logoUrl?: string | null;
  year?: string;
  /** Naslov iz admina (npr. "Athlete of the Year 2026"); bez njega "Priznanja {godina}". */
  title?: string | null;
  titleEn?: string | null;
  /** Sažeta traka za In focus karticu na početnoj. */
  compact?: boolean;
  className?: string;
  /** Logo bez bele pločice (providna pozadina), krupniji, sa zlatnim sjajem. Admin: honors_logo_framed = false. */
  bareLogo?: boolean;
};

/** Priznanja proglašena na takmičenju (npr. ISSF strelci godine). Stranica takmičenja i In focus kartica na početnoj. */
export function CompetitionHonors({ honors, locale, logoUrl, year, title, titleEn, compact = false, className = "", bareLogo = false }: Props) {
  const custom = (locale === "en" ? titleEn || title : title) || null;
  // Bez redova ploča postoji samo ako admin postavi naslov (najava pre proglašenja).
  if (honors.length === 0 && !custom) return null;
  const en = locale === "en";
  // Red bez imena = dobitnik još nije proglašen.
  const allPending = honors.every((honor) => !honor.name);
  const pending = allPending || honors.some((honor) => !honor.name);
  const heading = custom ?? (locale === "en" ? "Honours" : "Priznanja");
  const headingYear = custom ? null : year;
  const headingEl = (extra: string) => (
    <h2 className={`${DISPLAY} text-[1.9rem] font-extrabold uppercase leading-[0.95] tracking-[0.01em] [text-wrap:balance] sm:text-[2.6rem] ${extra}`} style={{ textShadow: "0 1px 18px rgb(255 214 140 / 0.35)" }}>
      {heading} {headingYear && <span className={`${MONO} text-[0.55em] font-medium align-middle`} style={{ color: GOLD }}>{headingYear}</span>}
    </h2>
  );
  // Gravirana linija: zlatni razmaknuti natpis između tankih linija koje se gube u mraku, sa zvezdicama kao ornamentom.
  const sparkle = <svg aria-hidden="true" viewBox="0 0 10 10" className="h-2.5 w-2.5 shrink-0" fill={GOLD}><path d="M5 0 6 4 10 5 6 6 5 10 4 6 0 5 4 4Z" /></svg>;
  const status = pending && (
    <p className={`flex items-center ${compact ? "mb-1.5 gap-2" : "mb-5 gap-3"}`} style={{ color: GOLD }}>
      <span aria-hidden="true" className={`h-px shrink-0 ${compact ? "w-4" : "w-8"}`} style={{ background: `linear-gradient(90deg, transparent, ${GOLD})` }} />
      {sparkle}
      <span className={`shrink-0 whitespace-nowrap font-semibold uppercase ${compact ? "text-[0.65rem] tracking-[0.14em] sm:tracking-[0.22em]" : "text-xs tracking-[0.2em] sm:tracking-[0.32em]"}`}>
        {allPending ? (en ? "To be announced" : "Proglašenje uskoro") : (en ? "Announcement underway" : "Proglašenje u toku")}
      </span>
      {sparkle}
      <span aria-hidden="true" className="h-px min-w-0 flex-1" style={{ background: `linear-gradient(90deg, ${GOLD}, transparent)` }} />
    </p>
  );
  const cols = honors.length > 4 && !compact ? "sm:grid-cols-2 lg:grid-cols-3" : honors.length > 1 ? "sm:grid-cols-2" : "";

  return (
    // Omotač bez vertikalnog odsecanja: zvezda odsjaja sme da izađe iznad ploče, ali ne i van njene širine.
    <div className={`relative [overflow-x:clip] ${className}`}>
      <section
        aria-label={headingYear ? `${heading} ${headingYear}` : heading}
        className="relative isolate overflow-hidden rounded-xl text-white"
        style={{ background: LIGHT, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${GOLD} 22%, transparent), 0 18px 40px -18px rgb(0 0 0 / 0.6)` }}
      >
        {/* Izvor svetla: zamućena topla mrlja u uglu, iznad podloge, ispod sadržaja. */}
        <div aria-hidden="true" className="pointer-events-none absolute -left-16 -top-20 -z-10 h-56 w-72 rounded-full blur-3xl" style={{ background: "rgb(255 210 130 / 0.32)" }} />
        {/* Jedan prelaz svetla preko ploče pri učitavanju (globals.css; bez njega kad je reduced motion). */}
        <div aria-hidden="true" className="honors-sheen pointer-events-none absolute inset-0 -z-10" />
        {/* Zlatni rub kao uglačan metal: odsjaj stalno klizi preko njega (globals.css; statičan kad je reduced motion). */}
        <div aria-hidden="true" className="relative h-[3px]" style={{ background: `linear-gradient(90deg, #F4DC9A, ${GOLD} 30%, color-mix(in srgb, ${GOLD} 25%, transparent))` }}>
          <span className="honors-glint pointer-events-none absolute left-0 top-0 h-7 w-full" />
        </div>

        {/* Pun prikaz: logo je uvek na vrhu, u redu sa naslovom; spisak ide ispod punom širinom. Kompaktno: logo levo, poravnat sa naslovom na vrhu. */}
        <div className={compact ? "flex items-start gap-3 px-3 py-3 sm:gap-4" : "p-5 sm:p-7"}>
          <div className={compact ? "flex shrink-0 items-center gap-3" : "mb-5 flex items-center gap-4 sm:gap-5"}>
            {logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element -- logo iz Supabase Storage, ista praksa kao zaglavlje takmičenja (unoptimized)
              <img
                src={logoUrl}
                alt=""
                className={bareLogo
                  ? `${compact ? "h-12 w-12" : "h-20 w-20 sm:h-28 sm:w-28"} shrink-0 object-contain`
                  : `${compact ? "h-11 w-11 p-1" : "h-16 w-16 p-1.5 sm:h-24 sm:w-24 sm:p-2"} shrink-0 rounded-lg bg-white object-contain`}
                style={bareLogo
                  ? { filter: "drop-shadow(0 0 14px rgb(255 210 130 / 0.35)) drop-shadow(0 4px 10px rgb(0 0 0 / 0.5))" }
                  : { boxShadow: `0 0 0 1px color-mix(in srgb, ${GOLD} 70%, transparent), 0 6px 24px -6px rgb(255 200 110 / 0.45)` }}
              />
            )}
            {!compact && headingEl("min-w-0")}
          </div>

          <div className="min-w-0 flex-1">
            {/* Naslov ploče (npr. "Athlete of the Year 2026") i u kompaktnoj traci — i kad su dobitnici već upisani. */}
            {compact && <p className={`${DISPLAY} ${honors.length > 0 ? "mb-2" : "mb-1.5"} text-xl font-extrabold uppercase leading-none [text-wrap:balance] sm:text-2xl`} style={{ textShadow: "0 1px 18px rgb(255 214 140 / 0.35)" }}>{heading}</p>}
            {status}
            {honors.length === 0 && !compact && (
              <p className="max-w-[48ch] text-base text-white/80">{en ? "Winners will be announced at this competition. Check back soon." : "Dobitnici će biti proglašeni na ovom takmičenju. Navratite uskoro."}</p>
            )}
            {honors.length > 0 && <ul className={`grid ${compact ? "gap-x-5 gap-y-2" : "gap-x-8 gap-y-4"} ${cols}`}>
              {honors.map((honor, index) => {
                const alpha2 = honor.noc ? NOC_LIST.find((entry) => entry.noc === honor.noc)?.alpha2 : null;
                const label = honorLabel(honor, locale);
                const name = !honor.name ? (
                  <span className={`flex items-center ${compact ? "h-5 sm:h-[1.3rem]" : "h-[1.55rem] sm:h-[1.9rem]"}`}>
                    <span aria-hidden="true" className={`honors-pending-bar block rounded ${compact ? "h-3" : "h-4"}`} style={{ width: `${[11, 8.5, 12.5, 9.5][index % 4]}rem`, maxWidth: "100%" }} />
                    <span className="sr-only">{en ? "Not announced yet" : "Još nije proglašeno"}</span>
                  </span>
                ) : (
                  <span className={`${DISPLAY} block break-words font-extrabold uppercase leading-tight ${compact ? "text-base sm:text-[1.05rem]" : "text-xl sm:text-2xl"}`} style={{ letterSpacing: "-0.01em" }}>
                    {honor.name}
                  </span>
                );
                return (
                  <li key={index} className="min-w-0">
                    {label && <span className="block text-xs font-bold uppercase tracking-[0.08em]" style={{ color: GOLD }}>{label}</span>}
                    <span className="flex min-w-0 items-center gap-2">
                      {honor.shooterId != null && honor.name
                        ? <ScopedLink href={`/strelci/${honor.shooterId}`} className="min-w-0 text-white no-underline decoration-[1.5px] underline-offset-4 hover:underline" style={{ textDecorationColor: GOLD }}>{name}</ScopedLink>
                        : <span className="min-w-0">{name}</span>}
                      {honor.noc && (
                        <span className="flex shrink-0 items-center gap-1.5">
                          {alpha2 && <span aria-hidden="true" className={`fi fi-${alpha2.toLowerCase()}`} style={{ width: 16, height: 11, borderRadius: 2, display: "inline-block" }} />}
                          <span className={`${MONO} text-xs text-white/75`}>{honor.noc}</span>
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>}
          </div>
        </div>
      </section>
      {/* Zvezda odsjaja (astigmatski zraci) prati odsjaj na zlatnom rubu, van ploče da ne bude odsečena. */}
      <div aria-hidden="true" className="honors-flare-track pointer-events-none absolute inset-x-0 top-px h-0">
        <span className="honors-flare"><span className="honors-flare-spin"><i /></span><b /></span>
      </div>
    </div>
  );
}
