import { admin, callerUid, json, preflight } from "../_shared/http.ts";
import { isDead, LinkError, resolveMedia } from "../_shared/links.ts";

// POST { room_id, link } -> { submission_id, feed }
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;

  const uid = await callerUid(req);
  if (!uid) return json({ error: "not_authenticated" }, 401);

  const { room_id, link } = await req.json().catch(() => ({}));
  if (typeof room_id !== "string" || typeof link !== "string") {
    return json({ error: "bad_request" }, 400);
  }

  try {
    const media = await resolveMedia(link);
    if (await isDead(media)) return json({ error: "video_unavailable" }, 422);

    const { data, error } = await admin.rpc("add_submission", {
      p_room: room_id, p_uid: uid,
      p_feed: media.feed, p_media_id: media.mediaId, p_clean_url: media.cleanUrl,
    });
    if (error) return json({ error: error.message }, 409);
    return json(data, 201);
  } catch (e) {
    if (e instanceof LinkError) return json({ error: e.code }, 422);
    console.error("submit-link", e instanceof Error ? e.name : "unknown"); // jamais le lien
    return json({ error: "internal" }, 500);
  }
});
