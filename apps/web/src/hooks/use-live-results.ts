"use client";

import { useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { mergePatches, type LivePatches, type LiveTuple } from "@/lib/live-patch";

const NONE: LivePatches = new Map();
const TICK_MS = 60_000;
/** Bez ijednog dodira/skrola ovoliko dugo: mesto se prepušta drugom, a stranica miruje do prvog dodira. */
const IDLE_MS = 20 * 60_000;

/**
 * Hici uživo za otvorenu disciplinu. Realtime vezu drži samo ko stvarno gleda: kad se stranica sakrije (drugi tab,
 * zaključan telefon, izlazak) veza se odmah gasi i mesto vraća serveru; kad se vrati, traži se ponovo.
 * Ko ne dobije mesto (lib/live-viewers) osvežava stranicu na minut, i to samo dok relay šalje.
 */
export function useLiveResults({ enabled, competitionId, discipline, onRefresh }: {
  enabled: boolean;
  competitionId: number;
  /** null = pregled takmičenja (bez mesta, samo osvežavanje). */
  discipline: string | null;
  onRefresh: () => void;
}): { patches: LivePatches; connected: boolean } {
  const [patches, setPatches] = useState<LivePatches>(NONE);
  const [connected, setConnected] = useState(false);
  const refresh = useRef(onRefresh);
  useEffect(() => { refresh.current = onRefresh; }, [onRefresh]);

  useEffect(() => {
    if (!enabled) return;
    const id = crypto.randomUUID();
    let client: SupabaseClient | null = null;
    let held = false; // imamo mesto na serveru
    let up = false; // veza radi
    let connecting = false;
    let joining = false;
    let dead = false;
    let lastInput = Date.now();
    let hiddenAt: number | null = null;
    let ticks = 0;
    let jitter: number | undefined;

    const awake = () => document.visibilityState === "visible" && Date.now() - lastInput < IDLE_MS;

    const drop = () => {
      const c = client;
      client = null; // pre gašenja: zatvaranje kanala odmah zove subscribe callback, pa opet drop()
      if (c) { void c.removeAllChannels(); void c.realtime.disconnect(); }
      up = false;
      connecting = false;
      if (!dead) setConnected(false);
      if (held) {
        held = false;
        navigator.sendBeacon("/api/live", JSON.stringify({ id, leave: true }));
      }
    };

    const connect = async () => {
      if (client || connecting) return;
      connecting = true;
      try {
        const { createClient } = await import("@supabase/supabase-js");
        if (dead || !held || !awake()) return drop();
        const c = client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "sm-live" },
        });
        c.channel(`live:${competitionId}:${discipline}`, { config: { private: true } })
          .on("broadcast", { event: "shots" }, ({ payload }) => {
            const rows = (payload as { r?: LiveTuple[] }).r;
            if (Array.isArray(rows)) setPatches((p) => mergePatches(p, rows));
          })
          .on("broadcast", { event: "refresh" }, ({ payload }) => {
            // Zvanična lista: svi gledaoci bi osvežili u istoj sekundi, pa se razmaknu.
            window.clearTimeout(jitter);
            jitter = window.setTimeout(() => refresh.current(), Math.random() * ((payload as { within?: number }).within ?? 5_000));
          })
          .subscribe((status) => {
            if (client !== c) return;
            if (status === "SUBSCRIBED") { up = true; connecting = false; setConnected(true); }
            else drop(); // greška ili limit: do sledećeg pokušaja (tick) važi obično osvežavanje
          });
      } catch {
        drop(); // biblioteka se nije učitala (mreža)
      }
    };

    const tick = async () => {
      if (joining || dead) return;
      if (!awake()) return drop();
      const first = ticks++ === 0;
      if (up && ticks % 2 === 0) return; // ko ima vezu javlja se na 2 min
      joining = true;
      try {
        const res = await fetch("/api/live", { method: "POST", body: JSON.stringify({ id, competitionId, discipline: discipline ?? "" }) });
        const { active, ok } = res.ok ? (await res.json()) as { active: boolean; ok: boolean } : { active: false, ok: false };
        held = ok;
        if (dead || !awake()) return drop();
        if (!up && active && !first) refresh.current();
        if (ok) void connect();
        else drop();
      } catch {
        // bez mreže: sledeći tick pokušava ponovo
      } finally {
        joining = false;
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        drop();
        return;
      }
      lastInput = Date.now();
      if (hiddenAt != null && Date.now() - hiddenAt > 15_000) refresh.current();
      hiddenAt = null;
      ticks = 0;
      void tick();
    };
    const onInput = () => {
      const wasIdle = !awake();
      lastInput = Date.now();
      if (wasIdle && document.visibilityState === "visible") { refresh.current(); ticks = 0; void tick(); }
    };

    void tick();
    const timer = window.setInterval(() => void tick(), TICK_MS);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", drop);
    const inputs = ["pointerdown", "keydown", "scroll", "touchstart"] as const;
    for (const e of inputs) window.addEventListener(e, onInput, { passive: true });
    return () => {
      dead = true;
      window.clearInterval(timer);
      window.clearTimeout(jitter);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", drop);
      for (const e of inputs) window.removeEventListener(e, onInput);
      drop();
      setPatches(NONE);
      setConnected(false);
    };
  }, [enabled, competitionId, discipline]);

  return { patches, connected };
}
