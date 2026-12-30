import { type FormEvent, useState } from "react";
import { Button, ErrorLine } from "../components/ui";
import { game } from "../lib/game";
import { go, memory, useAction } from "../lib/hooks";

export function Home({ code: fixedCode }: { code?: string }) {
  const [code, setCode] = useState(fixedCode ?? "");
  const [pseudo, setPseudo] = useState(memory.get("pseudo") ?? "");
  const { busy, error, run } = useAction();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { room_id } = await game.join(code, pseudo);
      memory.set("pseudo", pseudo);
      memory.set(`room:${code}`, room_id);
      if (fixedCode) location.reload(); else go(`/r/${code}`);
    });
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-5">
      <h1 className="text-[clamp(3rem,15vw,4.25rem)]">À qui est cette vidéo ?</h1>
      <form onSubmit={submit} className="flex flex-col gap-4">
        {fixedCode ? <p className="text-lg">Salon <strong className="tracking-wider">{fixedCode}</strong></p> : (
          <label className="flex flex-col gap-1.5 font-semibold">
            Code affiché sur la TV
            <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5))}
              autoComplete="off" autoCapitalize="characters" spellCheck={false} required minLength={5}
              className="rounded-xl bg-felt-deep px-4 py-3 text-3xl font-bold tracking-[0.2em]" />
          </label>
        )}
        <label className="block overflow-hidden rounded-2xl bg-white text-ink focus-within:ring-4 focus-within:ring-sun">
          <span className="block bg-[#e5383b] py-2.5 text-center text-lg font-semibold text-white">Salut, moi c'est</span>
          <input value={pseudo} onChange={(e) => setPseudo(e.target.value)} maxLength={20} required placeholder="ton pseudo"
            autoComplete="off" enterKeyHint="go"
            className="w-full bg-transparent px-4 py-6 text-center font-hand text-5xl outline-none placeholder:text-ink/45" />
        </label>
        <ErrorLine>{error}</ErrorLine>
        <Button type="submit" disabled={busy || code.length !== 5 || !pseudo.trim()}>Rejoindre</Button>
      </form>
      {!fixedCode && (
        <p>Tu es sur l'ordi branché à la TV ? <a href="#/host" className="font-bold underline underline-offset-4">Créer un salon</a></p>
      )}
    </main>
  );
}
