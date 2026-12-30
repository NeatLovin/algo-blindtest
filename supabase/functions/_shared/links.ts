// Normalisation des liens TikTok / Reels. Aucun accès à Deno : testable avec Node.

export type Feed = "tiktok" | "reels";
export type Media = { feed: Feed; mediaId: string; cleanUrl: string; checkUrl?: string };

export class LinkError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const HOSTS = new Set([
  "tiktok.com", "www.tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com",
  "instagram.com", "www.instagram.com", "m.instagram.com",
]);

/** Le menu Partager colle souvent du texte autour du lien : on prend la première URL. */
export function extractUrl(input: string): URL {
  const raw = input.slice(0, 2000).match(/https?:\/\/[^\s<>"']+/i)?.[0]
    ?? input.trim().match(/^(?:[a-z]+\.)?(?:tiktok|instagram)\.com\/\S+$/i)?.[0].replace(/^/, "https://");
  if (!raw) throw new LinkError("not_a_link");
  try {
    return assertAllowed(new URL(raw.replace(/[).,!?…»]+$/, "")));
  } catch (e) {
    throw e instanceof LinkError ? e : new LinkError("not_a_link");
  }
}

/** Liste blanche stricte, revérifiée à chaque redirection (protection SSRF). */
export function assertAllowed(url: URL): URL {
  if (!HOSTS.has(url.hostname) || url.port || url.username || url.password) {
    throw new LinkError("unsupported_site");
  }
  url.protocol = "https:";
  return url;
}

/** Renvoie le média, ou null si c'est un lien court à suivre. */
export function parseMedia(url: URL): Media | null {
  const path = url.pathname.replace(/\/+$/, "");

  if (url.hostname.endsWith("tiktok.com")) {
    const id = path.match(/\/(?:video|v|player\/v1|embed(?:\/v2)?)\/(\d{8,25})(?:\.html)?$/)?.[1];
    if (id) {
      const author = path.match(/^\/@([\w.-]+)\/video\//)?.[1];
      return {
        feed: "tiktok", mediaId: id,
        cleanUrl: `https://www.tiktok.com/player/v1/${id}`, // lecteur public officiel, sans connexion
        checkUrl: author && `https://www.tiktok.com/@${author}/video/${id}`,
      };
    }
    if (/^\/@[\w.-]+\/photo\//.test(path)) throw new LinkError("photo_not_supported");
    if (/^v[mt]\./.test(url.hostname) || path.startsWith("/t/")) return null;
    throw new LinkError("not_a_video");
  }

  // /accounts/login/?next=/reel/xxx : le lien visé est dans `next`.
  if (path === "/accounts/login" && url.searchParams.get("next")) {
    const next = assertAllowed(new URL(url.searchParams.get("next")!, "https://www.instagram.com"));
    if (next.pathname.startsWith("/accounts/")) throw new LinkError("unresolvable");
    return parseMedia(next);
  }
  if (path.startsWith("/share/")) return null;
  const code = path.match(/^(?:\/[\w.]+)?\/(?:reels?|p|tv)\/([\w-]{5,40})$/)?.[1];
  if (code) {
    return { feed: "reels", mediaId: code, cleanUrl: `https://www.instagram.com/reel/${code}/` };
  }
  throw new LinkError("not_a_video");
}

/** Suit les liens courts à la main, sans jamais télécharger la page. */
export async function resolveMedia(input: string, fetcher: typeof fetch = fetch): Promise<Media> {
  let url = extractUrl(input);
  for (let hop = 0; hop < 5; hop++) {
    const media = parseMedia(url);
    if (media) return media;
    let res: Response;
    try {
      res = await fetcher(url, { redirect: "manual", signal: AbortSignal.timeout(4000) });
    } catch {
      throw new LinkError("unresolvable");
    }
    await res.body?.cancel();
    const location = res.headers.get("location");
    if (!location) throw new LinkError("unresolvable");
    url = assertAllowed(new URL(location, url));
  }
  throw new LinkError("unresolvable");
}

/** oEmbed public TikTok : repère les vidéos supprimées ou privées. En cas de doute, on accepte. */
export async function isDead(media: Media, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (!media.checkUrl) return false; // Instagram exige un jeton : pas de vérification
  try {
    const res = await fetcher(
      `https://www.tiktok.com/oembed?url=${encodeURIComponent(media.checkUrl)}`,
      { signal: AbortSignal.timeout(3000) },
    );
    await res.body?.cancel();
    return res.status === 400 || res.status === 404;
  } catch {
    return false;
  }
}
