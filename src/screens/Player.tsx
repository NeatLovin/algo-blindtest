import { type ClipboardEvent, useEffect, useRef, useState } from "react";
import { Button, ErrorLine, NameTag, Notice, Ranking } from "../components/ui";
import { game, type RoomState } from "../lib/game";
import { go, memory, useAction, useCountdown, useRoom, useWakeLock } from "../lib/hooks";
import { explain } from "../lib/messages";
import { Home } from "./Home";

const indexed = (s: RoomState) => s.players.map((p, index) => ({ ...p, index }));

export function Player({ code }: { code: string }) {
  const [roomId] = useState(() => memory.get(`room:${code}`));
  const { state, offset, gone } = useRoom(roomId);
  useWakeLock();

  useEffect(() => { if (gone) memory.drop(`room:${code}`); }, [gone, code]);
  if (gone && state) return <Notice title="Salon fermé" action="Retour à l'accueil" onAction={() => go("/")}>Les liens, les votes et les scores ont été supprimés.</Notice>;
  if (!roomId || gone) return <Home code={code} />;
  if (!state) return null;
  // Place libérée par l'hôte ou appareil hôte : on repasse par l'entrée.
  if (!state.me) return <Home code={code} />;

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-5 p-5 pb-10">
      {state.phase === "lobby" && <Lobby room={roomId} state={state} />}
      {state.phase === "voting" && <Vote key={state.round_no} room={roomId} state={state} offset={offset} />}
      {state.phase === "reveal" && <Result state={state} />}
      {state.phase === "finished" && <><h1 className="text-5xl">C'est fini</h1><Ranking players={indexed(state)} me={state.me} /></>}
    </main>
  );
}

function Lobby({ room, state }: { room: string; state: RoomState }) {
  const mine = state.my_submissions ?? [];
  const left = state.videos_per_player - mine.length;
  const [busy, setBusy] = useState(false);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const canRead = Boolean(navigator.clipboard?.readText);

  const add = async (value: string) => {
    if (!value.trim()) return;
    setBusy(true);
    setProblems([]);
    const results = await game.submitLinks(room, value);
    setProblems([...new Set(results.flatMap((r) => (r.error ? [explain(r.error)] : [])))]);
    setText("");
    setBusy(false);
  };
  const fromClipboard = async () => {
    try { await add(await navigator.clipboard.readText()); } catch { setTyping(true); } // refusé : champ manuel
  };
  const onPaste = (e: ClipboardEvent) => { e.preventDefault(); void add(e.clipboardData.getData("text")); };

  return (
    <>
      <h1 className="text-5xl">{left > 0 ? "Mets tes vidéos" : "C'est bon, regarde la TV"}</h1>
      {left > 0 && (
        <>
          <p className="text-lg">Dans TikTok ou Instagram : Partager, Copier le lien, puis reviens ici. {left === 1 ? "Encore une." : `Encore ${left}.`}</p>
          {canRead && !typing && <Button onClick={fromClipboard} disabled={busy}>{busy ? "Vérification…" : "Coller le lien"}</Button>}
          {(!canRead || typing) && (
            <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void add(text); }}>
              <textarea aria-label="Liens TikTok ou Instagram" rows={2} value={text} onChange={(e) => setText(e.target.value)} onPaste={onPaste}
                placeholder={busy ? "Vérification…" : "Colle un ou plusieurs liens"} disabled={busy}
                className="rounded-xl bg-white px-4 py-3 text-lg text-ink placeholder:text-ink/60" />
              <Button type="submit" disabled={busy || !text.trim()}>Ajouter</Button>
            </form>
          )}
        </>
      )}
      {problems.map((p) => <ErrorLine key={p}>{p}</ErrorLine>)}
      {mine.length > 0 && (
        <ul className="flex flex-col gap-2">
          {mine.map((s, i) => (
            <li key={s.id} className="flex items-center justify-between rounded-xl bg-felt-deep py-1 pl-4">
              <a href={s.url} target="_blank" rel="noreferrer" className="py-2 font-semibold underline underline-offset-4">
                Vidéo {i + 1}, {s.feed === "tiktok" ? "TikTok" : "Reel"}
              </a>
              <button type="button" className="px-4 py-3 font-semibold" onClick={() => void game.removeSubmission(s.id).catch(() => {})}>Retirer</button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Vote({ room, state, offset }: { room: string; state: RoomState; offset: number }) {
  const round = state.round!;
  const [picked, setPicked] = useState<string | null>(round.my_vote);
  const { error, run } = useAction();
  const ms = useCountdown(round.ends_at, offset);
  const latest = useRef(0);
  const closed = ms <= 0;

  // Écran hôte endormi : passé un délai, un téléphone révèle à sa place.
  useEffect(() => {
    if (ms > -6000) return;
    const t = setTimeout(() => void game.reveal(room, round.no).catch(() => {}), Math.random() * 1500);
    return () => clearTimeout(t);
  }, [ms <= -6000, room, round.no]);

  const vote = async (owner: string) => {
    const call = ++latest.current;
    setPicked(owner); // retour immédiat, corrigé si le serveur refuse
    const ok = await run(() => game.vote(room, round.no, owner));
    if (!ok && call === latest.current) setPicked(round.my_vote);
  };
  const choices = indexed(state).filter((p) => p.submitted > 0 && p.id !== state.me);

  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <h1 className="text-4xl">À qui est cette vidéo ?</h1>
        <span role="timer" className="text-4xl font-extrabold tabular-nums">{Math.max(0, Math.ceil(ms / 1000))}</span>
      </div>
      <div className="grid grid-cols-2 gap-3" role="group" aria-label="Joueurs">
        {choices.map((p) => (
          <button key={p.id} type="button" aria-pressed={picked === p.id} disabled={closed} onClick={() => void vote(p.id)}
            className={`rounded-xl transition-transform ${picked === p.id ? "-rotate-3 ring-[6px] ring-sun" : ""}`}>
            <NameTag name={p.pseudo} index={p.index} dim={picked !== null && picked !== p.id} />
          </button>
        ))}
      </div>
      <ErrorLine>{error}</ErrorLine>
      <p className="text-lg" aria-live="polite">
        {closed ? "Vote fermé." : picked ? "C'est voté. Touche un autre nom pour changer." : "Touche un nom."}
      </p>
    </>
  );
}

function Result({ state }: { state: RoomState }) {
  const reveal = state.reveal!, players = indexed(state);
  const owner = players.find((p) => p.id === reveal.owner)!;
  const isMine = owner.id === state.me;
  const points = reveal.points.filter((p) => p.player === state.me).reduce((n, p) => n + p.points, 0);
  const voted = reveal.votes.some((v) => v.voter === state.me);
  const verdict = isMine ? (points ? "Personne ne t'a trouvé." : "C'était la tienne.")
    : points ? "Bien vu." : voted ? "Raté." : "Tu n'as pas voté.";
  return (
    <>
      <div className="stick mt-2"><NameTag name={owner.pseudo} index={owner.index} size="l" band="Cette vidéo est à" /></div>
      <h1 className="mt-3 text-4xl">{verdict}{points > 0 && ` +${points}`}</h1>
      <Ranking players={players} me={state.me} />
    </>
  );
}
