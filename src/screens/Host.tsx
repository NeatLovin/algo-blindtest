import { QRCodeSVG } from "qrcode.react";
import { type ReactNode, useEffect, useState } from "react";
import { Button, ErrorLine, NameTag, Notice, Ranking } from "../components/ui";
import { closeVideo, game, type RoomState, showVideo, videoOutOfReach } from "../lib/game";
import { go, memory, useAction, useCountdown, useRoom, useWakeLock } from "../lib/hooks";

export function HostCreate() {
  const { busy, error, run } = useAction();
  const [videos, setVideos] = useState(3);
  const [rounds, setRounds] = useState("");
  const [seconds, setSeconds] = useState(60);
  const create = () => run(async () => {
    const { room_id, code } = await game.create({ videosPerPlayer: videos, voteSeconds: seconds, maxRounds: rounds ? Number(rounds) : undefined });
    memory.set(`room:${code}`, room_id);
    go(`/host/${code}`);
  });
  const field = "rounded-lg bg-white px-3 py-2 text-lg font-semibold text-ink";
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-6 p-6">
      <h1 className="text-6xl">Crée le salon sur le grand écran</h1>
      <p className="text-xl">Cet appareil montre la partie. Toi aussi, tu joues avec ton téléphone.</p>
      <Button onClick={create} disabled={busy}>Créer le salon</Button>
      <ErrorLine>{error}</ErrorLine>
      <details>
        <summary className="cursor-pointer font-semibold">Réglages</summary>
        <div className="mt-4 grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-3">
          <label htmlFor="videos">Vidéos par joueur</label>
          <select id="videos" className={field} value={videos} onChange={(e) => setVideos(Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => <option key={n}>{n}</option>)}
          </select>
          <label htmlFor="rounds">Nombre de manches</label>
          <select id="rounds" className={field} value={rounds} onChange={(e) => setRounds(e.target.value)}>
            <option value="">Toutes les vidéos</option>
            {[5, 10, 15, 20, 30].map((n) => <option key={n}>{n}</option>)}
          </select>
          <label htmlFor="seconds">Temps de vote</label>
          <select id="seconds" className={field} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
            {[30, 45, 60, 90, 120].map((n) => <option key={n} value={n}>{n} s</option>)}
          </select>
        </div>
      </details>
    </main>
  );
}

export function Host({ code }: { code: string }) {
  const [roomId] = useState(() => memory.get(`room:${code}`));
  const { state, offset, gone } = useRoom(roomId);
  useWakeLock();
  if (!roomId || gone || (state && !state.is_host)) {
    return (
      <Notice title={gone && state ? "Salon supprimé" : "Ce salon n'est pas ouvert ici"} action="Créer un salon" onAction={() => go("/host")}>
        {gone && state ? "Les liens, les votes et les scores ont été effacés." : "Un salon se pilote depuis l'appareil qui l'a créé."}
      </Notice>
    );
  }
  if (!state) return null;
  return <Board room={roomId} state={state} offset={offset} />;
}

function Board({ room, state, offset }: { room: string; state: RoomState; offset: number }) {
  const { busy, error, run } = useAction();
  const players = state.players.map((p, index) => ({ ...p, index }));
  const active = players.filter((p) => p.active);
  const round = state.round;
  const ms = useCountdown(state.phase === "voting" ? round?.ends_at : undefined, offset);
  const allVoted = state.phase === "voting" && active.length > 0 && active.every((p) => round!.voted.includes(p.id));
  const over = ms <= -1500; // la tolérance réseau du serveur

  // Révélation automatique : chrono écoulé, ou tout le monde a voté (2 s pour changer d'avis).
  useEffect(() => {
    if (!over && !allVoted) return;
    const reveal = () => void game.reveal(room, state.round_no).catch(() => {});
    const t = setTimeout(reveal, over ? 0 : 2000);
    return () => clearTimeout(t);
  }, [over, allVoted, room, state.round_no]);

  useEffect(() => { if (state.phase === "finished") closeVideo(); }, [state.phase]);

  const next = () => run(() => game.next(room, state.round_no));
  const skip = () => run(() => game.skip(room, state.round_no));

  let side: ReactNode, main: ReactNode;
  if (state.phase === "lobby") {
    const joinUrl = `${location.origin}${location.pathname}#/r/${state.code}`;
    const ready = players.filter((p) => p.submitted > 0).length;
    side = (
      <div className="flex h-full flex-col items-center justify-center gap-5 rounded-3xl bg-white p-6 text-ink">
        <QRCodeSVG value={joinUrl} marginSize={1} className="h-auto w-full max-w-72" title="QR code pour rejoindre le salon" />
        <p className="text-6xl font-extrabold tracking-[0.12em]">{state.code}</p>
        <p className="text-center text-lg font-semibold">{location.host}</p>
      </div>
    );
    main = (
      <>
        <h1 className="text-[clamp(3rem,5.5vw,5.5rem)]">Scanne, mets tes vidéos</h1>
        {players.length === 0 ? <p className="text-2xl">Les joueurs apparaîtront ici.</p> : (
          <Tags>{players.map((p) => <NameTag key={p.id} name={p.pseudo} index={p.index} dim={!p.active} aside={`${p.submitted}/${state.videos_per_player}`} />)}</Tags>
        )}
        <Actions>
          <Button onClick={next} disabled={busy || ready < 3}>Lancer la première vidéo</Button>
          {ready < 3 && <p className="text-lg">Il faut 3 joueurs avec au moins une vidéo.</p>}
        </Actions>
      </>
    );
  } else if (state.phase === "voting" && round) {
    main = (
      <>
        <div className="flex items-start justify-between gap-8">
          <h1 className="text-[clamp(3rem,5.5vw,5.5rem)]">À qui est cette vidéo ?</h1>
          <span role="timer" className="text-[clamp(4rem,8vw,8rem)] font-extrabold leading-none tabular-nums">{Math.max(0, Math.ceil(ms / 1000))}</span>
        </div>
        <Tags>{active.map((p) => {
          const voted = round.voted.includes(p.id);
          return <NameTag key={p.id} name={p.pseudo} index={p.index} dim={!voted} aside={voted ? "a voté" : undefined} />;
        })}</Tags>
        <Actions>
          <Button onClick={() => run(() => game.reveal(room, state.round_no))} disabled={busy}>Révéler</Button>
          <Button kind="quiet" onClick={() => run(() => game.addTime(room))} disabled={busy}>Ajouter 15 s</Button>
          <Button kind="quiet" onClick={() => state.media && showVideo(state.media)}>Ouvrir la vidéo</Button>
          <Button kind="quiet" onClick={skip} disabled={busy}>Vidéo morte, passer</Button>
        </Actions>
      </>
    );
  } else if (state.phase === "reveal" && state.reveal) {
    const { reveal } = state;
    const owner = players.find((p) => p.id === reveal.owner)!;
    const found = reveal.votes.filter((v) => !v.decoy && v.owner === owner.id).map((v) => players.find((p) => p.id === v.voter)!.pseudo);
    const undetected = reveal.points.some((p) => p.reason === "undetected");
    main = (
      <>
        <div className="stick max-w-3xl self-start"><NameTag name={owner.pseudo} index={owner.index} size="l" band="Cette vidéo est à" /></div>
        <p className="text-3xl font-semibold">
          {found.length ? `Trouvé par ${new Intl.ListFormat("fr").format(found)}` : undetected ? `Personne n'a trouvé, +3 pour ${owner.pseudo}` : "Personne n'a trouvé"}
        </p>
        <div className="max-w-xl"><Ranking players={players} /></div>
        {videoOutOfReach() && <p className="text-xl font-semibold">Ferme la fenêtre vidéo avant de continuer, sinon elle joue encore.</p>}
        <Actions>
          {reveal.has_next
            ? <Button onClick={next} disabled={busy}>Vidéo suivante</Button>
            : <Button onClick={() => run(() => game.finish(room))} disabled={busy}>Voir le classement final</Button>}
          {reveal.has_next && <Button kind="quiet" onClick={() => run(() => game.finish(room))} disabled={busy}>Terminer la partie</Button>}
        </Actions>
      </>
    );
  } else {
    const best = Math.max(...players.map((p) => p.score));
    const winners = players.filter((p) => p.score === best && best > 0).map((p) => p.pseudo);
    return (
      <main className="mx-auto flex min-h-dvh max-w-3xl flex-col justify-center gap-8 p-8">
        <h1 className="text-7xl">{winners.length ? `${new Intl.ListFormat("fr").format(winners)} ${winners.length > 1 ? "gagnent" : "gagne"}` : "Personne n'a marqué"}</h1>
        <Ranking players={players} large />
        <Actions>
          <Button onClick={() => run(() => game.purge(room))} disabled={busy}>Supprimer le salon</Button>
          <p className="text-lg">Efface les liens, les votes et les scores. Sinon, c'est fait sous 24 h.</p>
        </Actions>
        <ErrorLine>{error}</ErrorLine>
      </main>
    );
  }

  return (
    <main className="grid min-h-dvh gap-8 p-6 lg:grid-cols-[min(38vw,calc((100dvh-3rem)*9/16))_1fr] lg:p-8">
      <div className="lg:h-[calc(100dvh-4rem)]">
        {side ?? (
          <div id="video-slot" className="hidden h-full items-center justify-center rounded-3xl bg-felt-deep p-8 text-center text-lg lg:flex">
            La vidéo s'ouvre ici, dans sa propre fenêtre.
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-col justify-center gap-7">
        {main}
        <ErrorLine>{error}</ErrorLine>
        {active.length > 0 && (
          <details className="text-base">
            <summary className="w-fit cursor-pointer font-semibold">Un joueur a changé de téléphone ?</summary>
            <p className="mt-2">Libère sa place : il rejoint avec le même pseudo et garde son score.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {active.map((p) => <Button key={p.id} kind="quiet" onClick={() => run(() => game.release(room, p.id))}>Libérer {p.pseudo}</Button>)}
            </div>
          </details>
        )}
      </div>
    </main>
  );
}

const Tags = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3">{children}</div>
);
const Actions = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap items-center gap-3">{children}</div>;
