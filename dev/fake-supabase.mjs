// Faux Supabase pour `npm run demo` : la vraie migration SQL sur un Postgres embarqué.
// Pas de temps réel ici, donc les écrans se mettent à jour par la relecture toutes les 5 s.
import { randomUUID } from "node:crypto";
import { createDb } from "../tests/db.mjs";
import { LinkError, resolveMedia } from "../supabase/functions/_shared/links.ts";

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const uidOf = (req) => {
  try { return JSON.parse(Buffer.from(req.headers.authorization.split(".")[1], "base64url")).sub; } catch { return null; }
};

export function fakeSupabase() {
  const ready = createDb();
  let queue = Promise.resolve();
  // Une seule connexion : on sérialise pour que chaque appel garde son identité.
  const sql = (uid, role, name, args) => (queue = queue.catch(() => {}).then(async () => {
    const db = await ready;
    const keys = Object.keys(args).filter((k) => /^p_\w+$/.test(k));
    await db.query("select set_config('test.uid', $1, false)", [uid ?? ""]);
    await db.exec(`set role ${role}`);
    try {
      const { rows } = await db.query(
        `select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`, keys.map((k) => args[k]));
      return rows[0].r;
    } finally { await db.exec("reset role"); }
  }));

  return async (req, res, next) => {
    const path = req.url.split("?")[0];
    if (!/^\/(auth|rest|functions)\/v1\//.test(path)) return next();
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body ?? null));
    };
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const uid = uidOf(req);
    try {
      if (path === "/auth/v1/signup") {
        const id = randomUUID(), exp = Math.floor(Date.now() / 1000) + 86400;
        const user = { id, aud: "authenticated", role: "authenticated", is_anonymous: true, app_metadata: {}, user_metadata: {} };
        return send(200, {
          access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: id, exp, role: "authenticated" })}.demo`,
          token_type: "bearer", expires_in: 86400, expires_at: exp, refresh_token: id, user,
        });
      }
      const rpc = path.match(/^\/rest\/v1\/rpc\/(\w+)$/)?.[1];
      if (rpc) return send(200, await sql(uid, "authenticated", rpc, body));
      if (path === "/functions/v1/submit-link") {
        const m = await resolveMedia(String(body.link));
        return send(201, await sql(null, "service_role", "add_submission", {
          p_room: body.room_id, p_uid: uid, p_feed: m.feed, p_media_id: m.mediaId, p_clean_url: m.cleanUrl,
        }));
      }
      send(404, { message: "not_found" });
    } catch (e) {
      const code = e instanceof LinkError ? e.code : e.message;
      send(e instanceof LinkError ? 422 : 400, { message: code, error: code });
    }
  };
}
