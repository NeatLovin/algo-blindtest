import { useCallback, useEffect, useState } from "react";
import { type RoomState, watchRoom } from "./game";
import { explain } from "./messages";

export const go = (path: string) => { location.hash = path; };

export function useHash() {
  const read = () => location.hash.replace(/^#/, "");
  const [hash, setHash] = useState(read);
  useEffect(() => {
    const update = () => setHash(read());
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return hash;
}

/** Mémoire légère du navigateur : confort seulement, le serveur reste la référence. */
export const memory = {
  get(key: string) { try { return localStorage.getItem(`blindtest:${key}`); } catch { return null; } },
  set(key: string, value: string) { try { localStorage.setItem(`blindtest:${key}`, value); } catch { /* navigation privée */ } },
  drop(key: string) { try { localStorage.removeItem(`blindtest:${key}`); } catch { /* idem */ } },
};

export function useRoom(roomId: string | null) {
  const [state, setState] = useState<RoomState | null>(null);
  const [offset, setOffset] = useState(0);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!roomId) return;
    return watchRoom(roomId, (s, o) => { setState(s); setOffset(o); }, () => setGone(true));
  }, [roomId]);
  return { state, offset, gone };
}

/** Millisecondes restantes, à l'heure du serveur. Peut devenir négatif. */
export function useCountdown(endsAt: string | undefined, offset: number) {
  const left = useCallback(() => (endsAt ? Date.parse(endsAt) - (Date.now() + offset) : Infinity), [endsAt, offset]);
  const [ms, setMs] = useState(left);
  useEffect(() => {
    setMs(left());
    if (!endsAt) return;
    const timer = setInterval(() => setMs(left()), 250);
    return () => clearInterval(timer);
  }, [endsAt, left]);
  return ms;
}

/** Lance une action, bloque les doubles clics et traduit l'erreur. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await action(); return true; } catch (e) { setError(explain((e as Error).message)); return false; } finally { setBusy(false); }
  }, []);
  return { busy, error, run };
}

/** Garde l'écran allumé pendant la partie, quand le navigateur le permet. */
export function useWakeLock() {
  useEffect(() => {
    let lock: { release(): Promise<void> } | undefined, stopped = false;
    const ask = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const got = await navigator.wakeLock?.request("screen");
        if (stopped) void got?.release(); else lock = got;
      } catch { /* batterie faible ou refusé */ }
    };
    void ask();
    document.addEventListener("visibilitychange", ask);
    return () => { stopped = true; document.removeEventListener("visibilitychange", ask); void lock?.release(); };
  }, []);
}
