import { createClient } from "@supabase/supabase-js";

export type Feed = "tiktok" | "reels";
export type Phase = "lobby" | "voting" | "reveal" | "finished";

export type RoomState = {
  server_now: string; version: number; phase: Phase; round_no: number; code: string;
  vote_seconds: number; videos_per_player: number; is_host: boolean; me: string | null;
  players: { id: string; pseudo: string; active: boolean; submitted: number; score: number }[];
  my_submissions?: { id: string; feed: Feed; url: string }[];
  round?: {
    no: number; ends_at: string; voted: string[]; my_vote: string | null;
  };
  media?: { feed: Feed; url: string }; // écran hôte seulement
  reveal?: {
    owner: string; feed: Feed; url: string; has_next: boolean;
    votes: { voter: string; owner: string; decoy: boolean }[];
    points: { player: string; reason: "owner" | "undetected"; points: number }[];
  };
};

// `npm run demo` : faux Supabase servi par Vite sur la même adresse.
const demo = import.meta.env.MODE === "demo";
const url = demo ? location.origin : import.meta.env.VITE_SUPABASE_URL;
const key = demo ? "demo" : import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
export const configured = Boolean(url && key);
export const supabase = createClient(url || "http://localhost", key || "absent");

export async function ensureSession() {
  const { data } = await supabase.auth.getSession();
  if (data.session) return;
  const { error } = await supabase.auth.signInAnonymously();
  if (error) throw error;
}

/** Le message d'erreur Postgres est un code stable (`vote_closed`, `pseudo_taken`…) à traduire dans l'UI. */
async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message);
  if (name !== "get_room_state") refreshNow?.();
  return data as T;
}

/** Relecture immédiate après ses propres actions, sans attendre le temps réel. */
let refreshNow: (() => void) | null = null;

async function callFunction<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    const details = await (error.context as Response | undefined)?.json?.().catch(() => null);
    throw new Error(details?.error ?? "network");
  }
  refreshNow?.();
  return data as T;
}

let videoWindow: Window | null = null;

/** Ouvre la fenêtre vidéo pile sur l'emplacement réservé de l'écran hôte (`#video-slot`). */
function openVideoWindow(target = "") {
  const slot = document.getElementById("video-slot")?.getBoundingClientRect();
  const chrome = window.outerHeight - window.innerHeight; // barres du navigateur
  const box = slot && slot.width > 200
    ? { width: slot.width, height: slot.height, left: window.screenX + slot.left, top: window.screenY + chrome + slot.top }
    : { width: 480, height: 900, left: window.screenX, top: window.screenY };
  const features = Object.entries(box).map(([k, v]) => `${k}=${Math.round(v)}`).join(",");
  // Nom fixe : la même fenêtre sert à toutes les manches.
  videoWindow = window.open(target, "blindtest-video", `popup,${features}`);
  return videoWindow;
}

const playable = (m: { feed: Feed; url: string }) => (m.feed === "tiktok" ? `${m.url}?autoplay=1&loop=1` : m.url);

export const showVideo = (media: { feed: Feed; url: string }) => openVideoWindow(playable(media)) !== null;
/**
 * Un site peut s'isoler de la page qui l'ouvre (en-tête COOP) : la fenêtre se dit alors fermée
 * et on ne peut plus ni la réutiliser ni la fermer. L'hôte doit le faire à la main.
 */
export const videoOutOfReach = () => videoWindow !== null && videoWindow.closed;
export const closeVideo = () => { videoWindow?.close(); videoWindow = null; };

/** La fenêtre est ouverte AVANT l'appel réseau, sinon le navigateur la bloque. */
async function openNextVideo(room: string, advance: () => Promise<Phase>): Promise<Phase> {
  const win = openVideoWindow();
  try {
    const phase = await advance();
    if (phase !== "voting") { closeVideo(); return phase; }
    if (!win) throw new Error("popup_blocked"); // la manche tourne : l'hôte a un bouton pour ouvrir
    const { media } = await rpc<RoomState>("get_room_state", { p_room: room });
    if (media) win.location.href = playable(media);
    return phase;
  } catch (e) {
    if ((e as Error).message !== "popup_blocked") closeVideo();
    throw e;
  }
}

export const game = {
  create: (o: { videosPerPlayer?: number; maxRounds?: number; voteSeconds?: number } = {}) =>
    rpc<{ room_id: string; code: string }>("create_room", {
      p_videos_per_player: o.videosPerPlayer ?? 3,
      p_max_rounds: o.maxRounds ?? null,
      p_vote_seconds: o.voteSeconds ?? 60,
    }),
  join: (code: string, pseudo: string) =>
    rpc<{ room_id: string; player_id: string }>("join_room", { p_code: code, p_pseudo: pseudo }),
  release: (room: string, player: string) =>
    rpc<void>("release_player", { p_room: room, p_player: player }),

  /**
   * Un seul champ : on y colle un ou plusieurs liens, avec ou sans texte autour.
   * Chaque lien réussit ou échoue séparément.
   */
  async submitLinks(room: string, text: string) {
    const links = text.match(/https?:\/\/\S+/gi) ?? [text];
    const results: { link: string; error?: string }[] = [];
    for (const link of links) {
      try {
        await callFunction("submit-link", { room_id: room, link });
        results.push({ link });
      } catch (e) {
        results.push({ link, error: (e as Error).message });
      }
    }
    return results;
  },
  removeSubmission: (id: string) => rpc<void>("remove_submission", { p_submission: id }),

  /** Un clic de l'hôte : manche suivante, vidéo ouverte, chrono lancé. À appeler directement dans le onClick. */
  next: (room: string, roundNo: number) =>
    openNextVideo(room, () => rpc<Phase>("start_round", { p_room: room, p_expected: roundNo })),
  /** Vidéo morte : manche annulée, on enchaîne. */
  skip: (room: string, roundNo: number) =>
    openNextVideo(room, () => rpc<Phase>("void_round", { p_room: room, p_round_no: roundNo })),
  addTime: (room: string, seconds = 15) => rpc<string>("add_time", { p_room: room, p_seconds: seconds }),
  /** Un tap sur un nom. Retaper un autre nom change le vote. */
  vote: (room: string, roundNo: number, owner: string) =>
    rpc<void>("cast_vote", { p_room: room, p_round_no: roundNo, p_guess_owner: owner }),
  reveal: (room: string, roundNo: number) => rpc<void>("reveal_round", { p_room: room, p_round_no: roundNo }),
  finish: (room: string) => rpc<void>("finish_game", { p_room: room }),
  purge: (room: string) => rpc<void>("purge_room", { p_room: room }),
};

/**
 * Suit un salon. Le temps réel ne sert que de sonnette : chaque message déclenche
 * une relecture complète, donc un message perdu ou en désordre est sans conséquence.
 */
export function watchRoom(
  roomId: string,
  onState: (state: RoomState, clockOffsetMs: number) => void,
  onGone: () => void,
) {
  let stopped = false, running = false, again = false, version = -1;

  async function refresh(): Promise<void> {
    if (stopped) return;
    if (running) { again = true; return; }
    running = true;
    try {
      const sent = Date.now();
      const state = await rpc<RoomState>("get_room_state", { p_room: roomId });
      const offset = Date.parse(state.server_now) - (sent + Date.now()) / 2;
      if (!stopped && state.version >= version) {
        version = state.version;
        onState(state, offset);
      }
    } catch (e) {
      if (!stopped && (e as Error).message === "room_not_found") { stop(); onGone(); }
      // Sinon : coupure réseau, le prochain passage réessaie.
    } finally {
      running = false;
      if (again) { again = false; void refresh(); }
    }
  }

  const channel = supabase
    .channel(`room:${roomId}`, { config: { private: true } })
    .on("broadcast", { event: "changed" }, () => void refresh())
    .on("broadcast", { event: "purged" }, () => { stop(); onGone(); });
  void supabase.realtime.setAuth().then(() => {
    if (!stopped) channel.subscribe((status) => { if (status === "SUBSCRIBED") void refresh(); });
  });

  // Filet de sécurité : retour d'arrière-plan (iOS coupe le socket) et relecture lente.
  const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", onVisible);
  const poll = setInterval(onVisible, 5000);
  const poke = () => void refresh();
  refreshNow = poke;
  void refresh();

  function stop() {
    if (stopped) return;
    stopped = true;
    if (refreshNow === poke) refreshNow = null;
    clearInterval(poll);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", onVisible);
    void supabase.removeChannel(channel);
  }
  return stop;
}
