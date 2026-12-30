# algo-blindtest

Blind test d'algo TikTok / Reels : un écran hôte, des téléphones qui votent.
Côté joueur : coller des liens, puis toucher un nom. C'est tout.

## Contenu

| Fichier | Rôle |
| --- | --- |
| `supabase/migrations/0001_init.sql` | Tables, règles d'accès, actions de jeu, scores, purge |
| `supabase/functions/submit-link` | Normalise un lien, suit les liens courts, enregistre la vidéo |
| `supabase/cron.sql` | Purge automatique après 24 h, à lancer à la main |
| `src/lib/game.ts` | Client typé : actions et suivi du salon |
| `src/screens/` | Accueil, téléphone (lobby, vote, résultat), écran hôte |
| `dev/fake-supabase.mjs` | Faux Supabase pour la démo locale |
| `tests/` | Parties complètes sur un Postgres embarqué, normalisation des liens |

## Essayer sans Supabase

Il faut Node 22.18 ou plus récent.

```bash
npm install
npm run demo
```

Ouvre l'adresse « Network » affichée, suivie de `#/host`, sur l'ordi, puis scanne le QR code avec des téléphones du même wifi.
Tout est gardé en mémoire et disparaît à l'arrêt. Sans temps réel, les écrans se mettent à jour toutes les 5 s.

## Mettre en ligne

```bash
npm test

npx supabase link --project-ref TON_PROJET
npx supabase db push
npx supabase functions deploy submit-link
npx supabase secrets set APP_ORIGIN=https://ton-domaine
cp .env.example .env.local
```

Dans le dashboard Supabase :

1. Auth : active les connexions anonymes et monte leur limite horaire (elle est par IP, donc par wifi).
2. Realtime Settings : désactive « Allow public access ».
3. Active l'extension `pg_cron`, puis lance `supabase/cron.sql`.

Ensuite, `npm run build` produit un site statique dans `dist/`, à poser sur n'importe quel hébergeur.

## À savoir

Si TikTok ou Instagram isolent leur page (en-tête COOP), le jeu ne peut plus fermer la fenêtre vidéo.
L'écran hôte demande alors de la fermer à la main avant la manche suivante.

## Règles de score (constantes dans `reveal_round`)

| Cas | Points |
| --- | --- |
| Bon propriétaire | +2 |
| Personne ne trouve, au moins 2 votes hors propriétaire | +3 au propriétaire |
