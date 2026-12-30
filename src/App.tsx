import { useEffect, useState } from "react";
import { configured, ensureSession } from "./lib/game";
import { useHash } from "./lib/hooks";
import { Home } from "./screens/Home";
import { Host, HostCreate } from "./screens/Host";
import { Player } from "./screens/Player";
import { Notice } from "./components/ui";

export function App() {
  const hash = useHash();
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (configured) ensureSession().then(() => setReady(true), () => setFailed(true));
  }, []);

  if (!configured) {
    return <Notice title="Supabase n'est pas configuré">Copie .env.example vers .env.local, remplis les deux valeurs, puis relance.</Notice>;
  }
  if (failed) {
    return (
      <Notice title="Connexion impossible" action="Réessayer" onAction={() => location.reload()}>
        Vérifie ton réseau. Si tout le monde est bloqué, la limite de connexions anonymes de Supabase est peut-être atteinte.
      </Notice>
    );
  }
  if (!ready) return null;

  const [page, code] = hash.split("/").filter(Boolean);
  if (page === "host") return code ? <Host key={code} code={code.toUpperCase()} /> : <HostCreate />;
  if (page === "r" && code) return <Player key={code} code={code.toUpperCase()} />;
  return <Home />;
}
