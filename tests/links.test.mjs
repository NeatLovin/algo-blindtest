import test from "node:test";
import assert from "node:assert/strict";
import { extractUrl, isDead, parseMedia, resolveMedia } from "../supabase/functions/_shared/links.ts";

const parse = (s) => parseMedia(extractUrl(s));
const ID = "6718335390845095173";

test("TikTok : toutes les formes donnent le même id, sans paramètre de partage", () => {
  for (const s of [
    `https://www.tiktok.com/@scout2015/video/${ID}?is_from_webapp=1&sender_device=pc&u_code=abc`,
    `Regarde ça ! https://www.tiktok.com/@scout2015/video/${ID}?_r=1 trop drôle`,
    `https://m.tiktok.com/v/${ID}.html`, `https://www.tiktok.com/player/v1/${ID}`,
    `(https://www.tiktok.com/@scout2015/video/${ID}).`,
    `tiktok.com/@scout2015/video/${ID}/`,
  ]) {
    const m = parse(s);
    assert.equal(m.feed, "tiktok"); assert.equal(m.mediaId, ID);
    assert.equal(m.cleanUrl, `https://www.tiktok.com/player/v1/${ID}`);
  }
});

test("Reels : igsh retiré, /reel, /reels et /p équivalents", () => {
  for (const s of ["https://www.instagram.com/reel/C9aBcD_ef-1/?igsh=MzRlODBiNWFlZA==",
    "https://instagram.com/reels/C9aBcD_ef-1", "https://www.instagram.com/p/C9aBcD_ef-1/",
    "https://www.instagram.com/un.pseudo/reel/C9aBcD_ef-1/",
    "https://www.instagram.com/accounts/login/?next=%2Freel%2FC9aBcD_ef-1%2F"]) {
    assert.deepEqual(parse(s), { feed: "reels", mediaId: "C9aBcD_ef-1",
      cleanUrl: "https://www.instagram.com/reel/C9aBcD_ef-1/" });
  }
});

test("liens refusés avec un code clair", () => {
  const code = (s, c) => assert.throws(() => parse(s), (e) => e.code === c, s);
  code("salut", "not_a_link");
  code("https://youtube.com/shorts/abc", "unsupported_site");
  code("https://tiktok.com.evil.io/@a/video/" + ID, "unsupported_site");
  code("https://vm.tiktok.com:8080/x", "unsupported_site");
  code("https://user:pw@www.tiktok.com/t/x", "unsupported_site");
  code(`https://www.tiktok.com/@a/photo/${ID}`, "photo_not_supported");
  code("https://www.instagram.com/un.pseudo/", "not_a_video");
});

const redirect = (map) => async (u) =>
  new Response(null, map[String(u)] ? { status: 302, headers: { location: map[String(u)] } } : { status: 200 });

test("lien court suivi, redirection hors liste blanche refusée", async () => {
  const ok = await resolveMedia("https://vm.tiktok.com/ZMabc/",
    redirect({ "https://vm.tiktok.com/ZMabc/": `https://www.tiktok.com/@a/video/${ID}?share_id=1` }));
  assert.equal(ok.mediaId, ID);
  const ig = await resolveMedia("https://www.instagram.com/share/reel/BAabc",
    redirect({ "https://www.instagram.com/share/reel/BAabc": "/reel/C9aBcD/?igsh=x" }));
  assert.equal(ig.mediaId, "C9aBcD");
  await assert.rejects(resolveMedia("https://vm.tiktok.com/x",
    redirect({ "https://vm.tiktok.com/x": "http://169.254.169.254/latest" })), { code: "unsupported_site" });
  await assert.rejects(resolveMedia("https://vm.tiktok.com/x", redirect({})), { code: "unresolvable" });
  await assert.rejects(resolveMedia("https://vm.tiktok.com/x",
    redirect({ "https://vm.tiktok.com/x": "https://vm.tiktok.com/x" })), { code: "unresolvable" });
});

test("vidéo morte détectée, panne d'oEmbed tolérée", async () => {
  const m = parse(`https://www.tiktok.com/@a/video/${ID}`);
  assert.equal(await isDead(m, async () => new Response(null, { status: 400 })), true);
  assert.equal(await isDead(m, async () => new Response("{}", { status: 200 })), false);
  assert.equal(await isDead(m, async () => { throw new Error("timeout"); }), false);
});
