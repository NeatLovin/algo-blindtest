// Joue des parties complètes sur un vrai Postgres embarqué (PGlite), sans projet Supabase.
import test from "node:test";
import assert from "node:assert/strict";
import { createDb } from "./db.mjs";

const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HOST = uid(1);

async function setup() {
  const db = await createDb();
  const as = async (who, sql, params = [], role = "authenticated") => {
    await db.query("select set_config('test.uid', $1, false)", [who ?? ""]);
    await db.exec(`set role ${role}`);
    try { return (await db.query(sql, params)).rows; } finally { await db.exec("reset role"); }
  };
  const one = async (...a) => Object.values((await as(...a))[0])[0];
  return { db, as, one, state: (who, room) => one(who, "select get_room_state($1)", [room]) };
}

/** Salon avec n joueurs, une vidéo chacun. */
async function party(n = 4, { max = null } = {}) {
  const t = await setup();
  const { room_id: room, code } = await t.one(HOST, "select create_room(3, $1, 45)", [max]);
  const ids = [];
  for (let i = 0; i < n; i++) {
    const { player_id } = await t.one(uid(10 + i), "select join_room($1, $2)", [code.toLowerCase(), `P${i}`]);
    ids.push(player_id);
    await t.one(null, "select add_submission($1,$2,$3,$4,$5)",
      [room, uid(10 + i), i % 2 ? "reels" : "tiktok", `media${i}`, `https://secret/${i}`], "service_role");
  }
  const truth = async () => (await t.db.query(
    `select s.owner_id, s.feed from rounds r join submissions s on s.id = r.submission_id
      where r.room_id = $1 order by r.no desc limit 1`, [room])).rows[0];
  return { ...t, room, code, ids, truth, u: (id) => uid(10 + ids.indexOf(id)) };
}
const fails = (p, msg) => assert.rejects(p, (e) => e.message.includes(msg), msg);
const VOTE = "select cast_vote($1,$2,$3)";

test("scores : 2 pour les votants, 0 pour le vote leurre, reveal rejouable", async () => {
  const g = await party(4);
  await g.as(HOST, "select start_round($1, 0)", [g.room]);
  const { owner_id: owner } = await g.truth();
  const [a, b, c] = g.ids.filter((x) => x !== owner);
  await g.as(g.u(a), VOTE, [g.room, 1, owner]);
  await g.as(g.u(b), VOTE, [g.room, 1, owner]);
  await g.as(g.u(c), VOTE, [g.room, 1, a]);
  await g.as(g.u(owner), VOTE, [g.room, 1, a]);
  for (let i = 0; i < 2; i++) await g.as(HOST, "select reveal_round($1, 1)", [g.room]);
  const s = await g.state(HOST, g.room);
  const score = Object.fromEntries(s.players.map((p) => [p.id, p.score]));
  assert.deepEqual([score[a], score[b], score[c], score[owner]], [2, 2, 0, 0]);
  assert.equal(s.reveal.owner, owner);
  assert.equal(s.reveal.votes.filter((v) => v.decoy).length, 1);
});

test("bonus de 3 si personne ne trouve, mais pas si presque personne n'a voté", async () => {
  for (const [voters, bonus] of [[3, 3], [2, 3], [1, 0], [0, 0]]) {
    const g = await party(4);
    await g.as(HOST, "select start_round($1, 0)", [g.room]);
    const { owner_id: owner } = await g.truth();
    const others = g.ids.filter((x) => x !== owner);
    for (const v of others.slice(0, voters))
      await g.as(g.u(v), VOTE, [g.room, 1, others.find((x) => x !== v)]);
    await g.as(HOST, "select reveal_round($1, 1)", [g.room]);
    const s = await g.state(HOST, g.room);
    assert.equal(s.players.find((p) => p.id === owner).score, bonus, `${voters} votants`);
  }
});

test("aucune fuite pendant le vote, même pour l'hôte", async () => {
  const g = await party(4);
  await g.as(HOST, "select start_round($1, 0)", [g.room]);
  const { owner_id: owner } = await g.truth();
  const keys = new Set();
  for (const id of g.ids) {
    const s = await g.state(g.u(id), g.room);
    assert.ok(!JSON.stringify(s).includes("secret") && !s.media && !s.reveal && !s.my_submissions);
    keys.add(JSON.stringify(Object.keys(s.round)));
  }
  assert.equal(keys.size, 1, "le propriétaire voit le même écran que les autres");
  const h = await g.state(HOST, g.room);
  assert.deepEqual(Object.keys(h.media).sort(), ["feed", "url"]);
  assert.ok(!h.reveal && !JSON.stringify(h.media).includes(owner));
  for (const t of ["rooms", "players", "submissions", "rounds", "votes", "score_events"])
    for (const role of ["anon", "authenticated"])
      await fails(g.as(g.u(owner), `select * from ${t}`, [], role), "permission denied");
  await fails(g.as(g.u(owner), "select add_submission($1,$2,'reels','x','y')", [g.room, g.u(owner)]), "permission denied");
  await fails(g.as(g.u(owner), "select purge_room($1)", [g.room]), "not_host");
  await fails(g.state(uid(99), g.room), "room_not_found");
  const { rows } = await g.db.query("select distinct payload - 'version' as p from realtime.messages");
  assert.deepEqual(rows.map((r) => r.p), [{}]);
});

test("double vote : le dernier l'emporte ; vote tardif, hors manche ou pour soi refusé", async () => {
  const g = await party(4);
  await g.as(HOST, "select start_round($1, 0)", [g.room]);
  const { owner_id: owner } = await g.truth();
  const [a, b] = g.ids.filter((x) => x !== owner);
  await g.as(g.u(a), VOTE, [g.room, 1, b]);
  await g.as(g.u(a), VOTE, [g.room, 1, owner]);
  assert.deepEqual((await g.state(g.u(a), g.room)).round.voted, [a]);
  assert.equal((await g.state(g.u(a), g.room)).round.my_vote, owner);
  await fails(g.as(g.u(a), VOTE, [g.room, 1, a]), "bad_guess");
  await fails(g.as(g.u(a), VOTE, [g.room, 2, owner]), "vote_closed");
  await fails(g.as(HOST, VOTE, [g.room, 1, owner]), "not_a_player");
  await fails(g.as(g.u(a), "select reveal_round($1, 1)", [g.room]), "not_host");
  await g.db.exec("update rounds set ends_at = now() - interval '1 second'");
  await g.as(g.u(b), VOTE, [g.room, 1, owner]);               // dans la tolérance
  await g.db.exec("update rounds set ends_at = now() - interval '3 seconds'");
  await fails(g.as(g.u(b), VOTE, [g.room, 1, a]), "vote_closed");
  await g.as(g.u(a), "select reveal_round($1, 1)", [g.room]);        // hôte endormi
  assert.equal((await g.state(g.u(a), g.room)).phase, "reveal");
  await fails(g.as(g.u(b), VOTE, [g.room, 1, a]), "vote_closed");
});

test("partie complète : double clic, vidéo morte, fin, purge", async () => {
  const g = await party(4);
  await g.as(HOST, "select start_round($1, 0)", [g.room]);
  await g.as(HOST, "select start_round($1, 0)", [g.room]);           // double clic
  assert.equal((await g.state(HOST, g.room)).round_no, 1);
  await fails(g.as(HOST, "select start_round($1, 1)", [g.room]), "bad_phase");
  await g.as(HOST, "select void_round($1, 1)", [g.room]);            // manche 1 annulée
  await g.as(HOST, "select void_round($1, 1)", [g.room]);
  assert.equal((await g.state(HOST, g.room)).round_no, 2);
  for (let n = 2; n <= 4; n++) {
    await g.as(HOST, "select reveal_round($1, $2)", [g.room, n]);
    await g.as(HOST, "select start_round($1, $2)", [g.room, n]);
  }
  const s = await g.state(HOST, g.room);
  assert.equal(s.phase, "finished"); assert.ok(!s.reveal && !s.media);
  await g.as(HOST, "select purge_room($1)", [g.room]);
  for (const t of ["rooms", "players", "submissions", "rounds", "votes", "score_events"])
    assert.equal((await g.db.query(`select count(*)::int n from ${t}`)).rows[0].n, 0, t);
});

test("chrono : lancé avec la manche, +15 s par l'hôte seulement", async () => {
  const g = await party(3);
  await g.as(HOST, "select start_round($1, 0)", [g.room]);
  const s = await g.state(HOST, g.room);
  const left = Date.parse(s.round.ends_at) - Date.parse(s.server_now);
  assert.ok(left > 40000 && left <= 45000);
  const t = await g.one(HOST, "select add_time($1)", [g.room]);
  assert.equal(+t - Date.parse(s.round.ends_at) >> 0, 15000);
  await fails(g.as(uid(10), "select add_time($1)", [g.room]), "not_host");
});

test("max_rounds ignore les manches annulées", async () => {
  const g = await party(4, { max: 2 });
  await g.as(HOST, "select start_round($1, 0)", [g.room]);
  await g.as(HOST, "select void_round($1, 1)", [g.room]);
  await g.as(HOST, "select reveal_round($1, 2)", [g.room]);
  assert.equal((await g.state(HOST, g.room)).reveal.has_next, true);
  await g.as(HOST, "select start_round($1, 2)", [g.room]);
  assert.equal((await g.state(HOST, g.room)).phase, "voting");
  await g.as(HOST, "select reveal_round($1, 3)", [g.room]);
  assert.equal((await g.state(HOST, g.room)).reveal.has_next, false);
  assert.equal(await g.one(HOST, "select start_round($1, 3)", [g.room]), "finished");
});

test("entrée : pseudo pris, place libérée, doublon, quota, minimum de joueurs", async () => {
  const g = await party(2);
  const join = (u, p) => g.one(u, "select join_room($1, $2)", [g.code, p]);
  await fails(g.as(HOST, "select start_round($1, 0)", [g.room]), "need_three_players");
  await fails(join(uid(50), " p0 "), "pseudo_taken");
  await fails(join(HOST, "Hôte"), "host_is_screen");
  await fails(g.one(uid(50), "select join_room('ZZZZZ', 'x')"), "room_not_found");
  assert.equal((await join(uid(10), "autre")).player_id, g.ids[0]);  // même navigateur
  await fails(g.as(uid(10), "select release_player($1, $2)", [g.room, g.ids[0]]), "not_host");
  await g.as(HOST, "select release_player($1, $2)", [g.room, g.ids[0]]);
  assert.equal((await join(uid(50), "P0")).player_id, g.ids[0]);     // nouveau téléphone
  const add = (u, m) => g.as(null, "select add_submission($1,$2,'tiktok',$3,'u')", [g.room, u, m], "service_role");
  await fails(add(uid(11), "media0"), "duplicate_video");
  await add(uid(11), "x1"); await add(uid(11), "x2");
  await fails(add(uid(11), "x3"), "quota_reached");
});

test("temps réel : seuls les membres écoutent", async () => {
  const g = await party(4);
  const listen = async (who, topic) => {
    await g.db.query("select set_config('test.topic', $1, false)", [topic]);
    return (await g.as(who, "select 1 from realtime.messages limit 1")).length;
  };
  assert.equal(await listen(uid(10), `room:${g.room}`), 1);
  assert.equal(await listen(uid(99), `room:${g.room}`), 0);
  assert.equal(await listen(uid(10), "room:n'importe quoi"), 0);
});
