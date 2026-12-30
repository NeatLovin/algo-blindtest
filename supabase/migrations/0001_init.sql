-- Blind test d'algo : schéma, règles d'accès, actions de jeu.
-- Principe : aucune table n'est lisible ni modifiable en direct par le client.
-- Tout passe par des fonctions SECURITY DEFINER, donc un seul endroit à auditer.

create schema if not exists private;

create type public.room_phase   as enum ('lobby', 'voting', 'reveal', 'finished');
create type public.round_status as enum ('open', 'revealed', 'voided');
create type public.feed         as enum ('tiktok', 'reels');

-- ───────────────────────── Tables ─────────────────────────

create table public.rooms (
  id                uuid primary key default gen_random_uuid(),
  code              text not null unique check (code ~ '^[A-HJKMNP-Z2-9]{5}$'),
  host_uid          uuid not null,              -- l'écran, pas un joueur
  phase             public.room_phase not null default 'lobby',
  round_no          int  not null default 0,
  max_rounds        int  check (max_rounds between 1 and 100),   -- null = toutes les vidéos
  videos_per_player int  not null default 3  check (videos_per_player between 1 and 10),
  vote_seconds      int  not null default 60 check (vote_seconds between 10 and 180),
  version           bigint not null default 0,  -- +1 à chaque changement visible
  created_at        timestamptz not null default now(),
  expires_at        timestamptz not null default now() + interval '24 hours'
);

create table public.players (
  id        uuid primary key default gen_random_uuid(),
  room_id   uuid not null references public.rooms on delete cascade,
  uid       uuid,                               -- null = place libérée par l'hôte
  pseudo    text not null check (char_length(pseudo) between 1 and 20),
  joined_at timestamptz not null default now(),
  unique (room_id, uid)
);
create unique index players_pseudo_uniq on public.players (room_id, lower(pseudo));

-- SECRET jusqu'au reveal : qui a soumis quoi.
create table public.submissions (
  id         uuid primary key default gen_random_uuid(),
  room_id    uuid not null references public.rooms on delete cascade,
  owner_id   uuid not null references public.players on delete cascade,
  feed       public.feed not null,              -- déduit du lien par le serveur
  media_id   text not null,
  clean_url  text not null,                     -- reconstruite, sans paramètre de partage
  created_at timestamptz not null default now(),
  unique (room_id, feed, media_id)
);

create table public.rounds (
  id            uuid primary key default gen_random_uuid(),
  room_id       uuid not null references public.rooms on delete cascade,
  no            int  not null,
  submission_id uuid not null unique references public.submissions on delete cascade,
  status        public.round_status not null default 'open',
  ends_at       timestamptz not null,
  created_at    timestamptz not null default now(),
  unique (room_id, no)
);

create table public.votes (
  round_id    uuid not null references public.rounds on delete cascade,
  voter_id    uuid not null references public.players on delete cascade,
  guess_owner uuid not null references public.players on delete cascade,
  voted_at    timestamptz not null default now(),
  primary key (round_id, voter_id),             -- double vote impossible
  check (guess_owner <> voter_id)
);

create table public.score_events (
  round_id  uuid not null references public.rounds on delete cascade,
  player_id uuid not null references public.players on delete cascade,
  reason    text not null check (reason in ('owner', 'undetected')),
  points    int  not null,
  primary key (round_id, player_id, reason)     -- double reveal sans effet
);

-- ───────────────────────── Verrouillage ─────────────────────────

alter table public.rooms        enable row level security;
alter table public.players      enable row level security;
alter table public.submissions  enable row level security;
alter table public.rounds       enable row level security;
alter table public.votes        enable row level security;
alter table public.score_events enable row level security;
-- Aucune policy : tout est refusé par défaut.
revoke all on public.rooms, public.players, public.submissions,
              public.rounds, public.votes, public.score_events from anon, authenticated;

-- ───────────────────────── Helpers privés ─────────────────────────

create function private.is_member(p_room uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.rooms   where id = p_room and host_uid = auth.uid())
      or exists (select 1 from public.players where room_id = p_room and uid = auth.uid());
$$;

-- 'room:<uuid>' -> membre ? (false si le format est inattendu)
create function private.can_listen(p_topic text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_topic !~ '^room:[0-9a-f-]{36}$' then return false; end if;
  return private.is_member(substr(p_topic, 6)::uuid);
end $$;

-- Verrouille le salon : votes et transitions passent un par un.
create function private.lock_room(p_room uuid) returns public.rooms
language plpgsql security definer set search_path = '' as $$
declare g public.rooms;
begin
  select * into g from public.rooms where id = p_room for update;
  if not found or g.expires_at < now() then raise exception 'room_not_found'; end if;
  return g;
end $$;

create function private.lock_room_as_host(p_room uuid) returns public.rooms
language plpgsql security definer set search_path = '' as $$
declare g public.rooms := private.lock_room(p_room);
begin
  if g.host_uid is distinct from auth.uid() then raise exception 'not_host'; end if;
  return g;
end $$;

create function private.my_player(p_room uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid;
begin
  select id into v from public.players where room_id = p_room and uid = auth.uid();
  if v is null then raise exception 'not_a_player'; end if;
  return v;
end $$;

-- Le message temps réel dit seulement « ça a changé ». Il ne contient aucun secret.
create function private.notify_room(p_room uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v bigint;
begin
  update public.rooms set version = version + 1 where id = p_room returning version into v;
  perform realtime.send(jsonb_build_object('version', v), 'changed', 'room:' || p_room, true);
end $$;

-- ───────────────────────── Salon ─────────────────────────

create function public.create_room(
  p_videos_per_player int default 3, p_max_rounds int default null, p_vote_seconds int default 60
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';  -- sans 0/O, 1/I/L
  v_code text; v_id uuid;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  for attempt in 1..10 loop
    select string_agg(substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1), '')
      into v_code from generate_series(1, 5);
    insert into public.rooms (code, host_uid, videos_per_player, max_rounds, vote_seconds)
    values (v_code, auth.uid(), p_videos_per_player, p_max_rounds, p_vote_seconds)
    on conflict (code) do nothing returning id into v_id;
    if v_id is not null then
      return jsonb_build_object('room_id', v_id, 'code', v_code);
    end if;
  end loop;
  raise exception 'code_generation_failed';
end $$;

-- Rejoindre, ou revenir : même navigateur, ou pseudo libéré par l'hôte.
create function public.join_room(p_code text, p_pseudo text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.rooms; v_pseudo text := btrim(regexp_replace(p_pseudo, '\s+', ' ', 'g'));
  v_player uuid; v_uid uuid; v_id uuid;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  select id into v_id from public.rooms where code = upper(btrim(p_code));
  g := private.lock_room(v_id);
  if g.host_uid = auth.uid() then raise exception 'host_is_screen'; end if;

  select id into v_player from public.players where room_id = g.id and uid = auth.uid();
  if v_player is not null then
    return jsonb_build_object('room_id', g.id, 'player_id', v_player);
  end if;
  if g.phase = 'finished' then raise exception 'game_finished'; end if;

  select id, uid into v_player, v_uid from public.players
   where room_id = g.id and lower(pseudo) = lower(v_pseudo);
  if v_player is not null then
    if v_uid is not null then raise exception 'pseudo_taken'; end if;
    update public.players set uid = auth.uid() where id = v_player;
  else
    if (select count(*) from public.players where room_id = g.id) >= 20 then
      raise exception 'room_full';
    end if;
    insert into public.players (room_id, uid, pseudo) values (g.id, auth.uid(), v_pseudo)
    returning id into v_player;
  end if;
  perform private.notify_room(g.id);
  return jsonb_build_object('room_id', g.id, 'player_id', v_player);
end $$;

-- Téléphone changé, navigation privée fermée : l'hôte libère la place, le joueur la reprend.
create function public.release_player(p_room uuid, p_player uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_room_as_host(p_room);
  update public.players set uid = null where id = p_player and room_id = p_room;
  perform private.notify_room(p_room);
end $$;

-- ───────────────────────── Soumissions ─────────────────────────

-- Appelée UNIQUEMENT par l'edge function submit-link (service_role) :
-- le client ne peut donc pas déclarer un feed ou un id à la main.
create function public.add_submission(
  p_room uuid, p_uid uuid, p_feed public.feed, p_media_id text, p_clean_url text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.rooms := private.lock_room(p_room); v_player uuid; s public.submissions;
begin
  if g.phase <> 'lobby' then raise exception 'submissions_closed'; end if;
  select id into v_player from public.players where room_id = p_room and uid = p_uid;
  if v_player is null then raise exception 'not_a_player'; end if;
  if (select count(*) from public.submissions where owner_id = v_player) >= g.videos_per_player then
    raise exception 'quota_reached';
  end if;
  insert into public.submissions (room_id, owner_id, feed, media_id, clean_url)
  values (p_room, v_player, p_feed, p_media_id, p_clean_url)
  on conflict (room_id, feed, media_id) do nothing returning * into s;
  if s.id is null then raise exception 'duplicate_video'; end if;
  perform private.notify_room(p_room);
  return jsonb_build_object('submission_id', s.id, 'feed', s.feed);
end $$;

create function public.remove_submission(p_submission uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.submissions; g public.rooms;
begin
  select * into s from public.submissions where id = p_submission;
  if not found then raise exception 'not_allowed'; end if;
  g := private.lock_room(s.room_id);
  if g.phase <> 'lobby' then raise exception 'submissions_closed'; end if;
  if s.owner_id <> private.my_player(s.room_id) then raise exception 'not_allowed'; end if;
  delete from public.submissions where id = p_submission;
  perform private.notify_room(s.room_id);
end $$;

-- ───────────────────────── Machine à états ─────────────────────────

-- lobby|reveal -> voting (ou -> finished s'il ne reste rien).
-- p_expected = numéro de manche affiché à l'écran : un double clic n'avance qu'une fois.
create function public.start_round(p_room uuid, p_expected int) returns public.room_phase
language plpgsql security definer set search_path = '' as $$
declare g public.rooms := private.lock_room_as_host(p_room); s public.submissions; v_played int;
begin
  if g.round_no <> p_expected then return g.phase; end if;
  if g.phase not in ('lobby', 'reveal') then raise exception 'bad_phase'; end if;
  if g.phase = 'lobby' and
     (select count(distinct owner_id) from public.submissions where room_id = p_room) < 3 then
    raise exception 'need_three_players';
  end if;

  select count(*) into v_played from public.rounds where room_id = p_room and status = 'revealed';
  if g.max_rounds is null or v_played < g.max_rounds then
    select * into s from public.submissions x
     where x.room_id = p_room
       and not exists (select 1 from public.rounds r where r.submission_id = x.id)
     order by random() limit 1;
  end if;

  if s.id is null then
    update public.rooms set phase = 'finished' where id = p_room;
    perform private.notify_room(p_room);
    return 'finished';
  end if;

  insert into public.rounds (room_id, no, submission_id, ends_at)
  values (p_room, g.round_no + 1, s.id, now() + make_interval(secs => g.vote_seconds));
  update public.rooms set phase = 'voting', round_no = g.round_no + 1 where id = p_room;
  perform private.notify_room(p_room);
  return 'voting';
end $$;

-- Vidéo lente à charger ou débat en cours : l'hôte rajoute du temps.
create function public.add_time(p_room uuid, p_seconds int default 15) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare g public.rooms := private.lock_room_as_host(p_room); v_end timestamptz;
begin
  if g.phase <> 'voting' then raise exception 'bad_phase'; end if;
  update public.rounds
     set ends_at = greatest(ends_at, now()) + make_interval(secs => least(greatest(p_seconds, 1), 60))
   where room_id = p_room and no = g.round_no returning ends_at into v_end;
  perform private.notify_room(p_room);
  return v_end;
end $$;

-- Vote modifiable jusqu'à la fin du chrono : le dernier l'emporte.
-- Le propriétaire vote AUSSI (vote leurre, 0 point) et reçoit la même réponse que les autres.
create function public.cast_vote(
  p_room uuid, p_round_no int, p_guess_owner uuid
) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.rooms := private.lock_room(p_room); r public.rounds; v_me uuid := private.my_player(p_room);
begin
  if g.phase <> 'voting' or g.round_no <> p_round_no then raise exception 'vote_closed'; end if;
  select * into r from public.rounds where room_id = p_room and no = g.round_no;
  -- clock_timestamp : l'heure réelle après l'attente du verrou. 1,5 s de tolérance réseau.
  if clock_timestamp() > r.ends_at + interval '1.5 seconds' then
    raise exception 'vote_closed';
  end if;
  if p_guess_owner is null or p_guess_owner = v_me or not exists (
       select 1 from public.submissions where room_id = p_room and owner_id = p_guess_owner) then
    raise exception 'bad_guess';
  end if;

  insert into public.votes (round_id, voter_id, guess_owner)
  values (r.id, v_me, p_guess_owner)
  on conflict (round_id, voter_id) do update
    set guess_owner = excluded.guess_owner, voted_at = now();
  perform private.notify_room(p_room);
end $$;

-- voting -> reveal. L'hôte quand il veut, n'importe quel joueur une fois le chrono écoulé
-- (la partie survit à un onglet hôte endormi).
create function public.reveal_round(p_room uuid, p_round_no int) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c_owner constant int := 2;  c_undetected constant int := 3;
  g public.rooms := private.lock_room(p_room); r public.rounds; s public.submissions;
begin
  if not private.is_member(p_room) then raise exception 'not_a_player'; end if;
  if g.round_no <> p_round_no or g.phase = 'reveal' then return; end if;   -- déjà fait
  if g.phase <> 'voting' then raise exception 'bad_phase'; end if;
  select * into r from public.rounds where room_id = p_room and no = g.round_no;
  if g.host_uid <> auth.uid() and now() < r.ends_at + interval '1.5 seconds' then
    raise exception 'not_host';
  end if;
  select * into s from public.submissions where id = r.submission_id;

  insert into public.score_events (round_id, player_id, reason, points)
  select r.id, voter_id, 'owner', c_owner from public.votes
   where round_id = r.id and voter_id <> s.owner_id and guess_owner = s.owner_id
  union all
  -- Personne n'a trouvé : bonus au propriétaire, s'il y a eu au moins 2 vrais votes.
  select r.id, s.owner_id, 'undetected', c_undetected
   where (select count(*) >= 2 and bool_and(guess_owner <> s.owner_id)
            from public.votes where round_id = r.id and voter_id <> s.owner_id)
  on conflict do nothing;

  update public.rounds set status = 'revealed' where id = r.id;
  update public.rooms  set phase  = 'reveal'   where id = p_room;
  perform private.notify_room(p_room);
end $$;

-- Vidéo morte ou illisible : manche annulée, 0 point, on enchaîne.
create function public.void_round(p_room uuid, p_round_no int) returns public.room_phase
language plpgsql security definer set search_path = '' as $$
declare g public.rooms := private.lock_room_as_host(p_room);
begin
  if g.round_no <> p_round_no then return g.phase; end if;
  if g.phase <> 'voting' then raise exception 'bad_phase'; end if;
  update public.rounds set status = 'voided' where room_id = p_room and no = p_round_no;
  update public.rooms  set phase  = 'reveal' where id = p_room;
  return public.start_round(p_room, p_round_no);
end $$;

create function public.finish_game(p_room uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.rooms := private.lock_room_as_host(p_room);
begin
  if g.phase = 'finished' then return; end if;
  if g.phase <> 'reveal' then raise exception 'bad_phase'; end if;
  update public.rooms set phase = 'finished' where id = p_room;
  perform private.notify_room(p_room);
end $$;

-- Bouton de fin : tout part en cascade, puis chaque écran est prévenu.
create function public.purge_room(p_room uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_room_as_host(p_room);
  perform realtime.send('{}'::jsonb, 'purged', 'room:' || p_room, true);
  delete from public.rooms where id = p_room;
end $$;

-- ───────────────────────── Lecture : une seule porte ─────────────────────────

-- Renvoie exactement ce que l'appelant a le droit de voir à cet instant.
create function public.get_room_state(p_room uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare g public.rooms; r public.rounds; s public.submissions; v_me uuid; v_host boolean; j jsonb;
begin
  if not private.is_member(p_room) then raise exception 'room_not_found'; end if;
  select * into g from public.rooms where id = p_room;
  v_host := g.host_uid = auth.uid();
  select id into v_me from public.players where room_id = p_room and uid = auth.uid();

  j := jsonb_build_object(
    'server_now', clock_timestamp(),            -- pour corriger l'horloge du téléphone
    'version', g.version, 'phase', g.phase, 'round_no', g.round_no, 'code', g.code,
    'vote_seconds', g.vote_seconds, 'videos_per_player', g.videos_per_player,
    'is_host', v_host, 'me', v_me,
    'players', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'pseudo', p.pseudo, 'active', p.uid is not null,
        'submitted', (select count(*) from public.submissions x where x.owner_id = p.id),
        'score', (select coalesce(sum(points), 0) from public.score_events e where e.player_id = p.id)
      ) order by p.joined_at, p.id), '[]') from public.players p where p.room_id = p_room));

  if g.phase = 'lobby' and v_me is not null then
    j := j || jsonb_build_object('my_submissions', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'feed', x.feed, 'url', x.clean_url
      ) order by x.created_at), '[]') from public.submissions x where x.owner_id = v_me));
  end if;

  if g.phase in ('voting', 'reveal') then
    select * into r from public.rounds where room_id = p_room and no = g.round_no;
    select * into s from public.submissions where id = r.submission_id;
    j := j || jsonb_build_object('round', jsonb_build_object(
      'no', r.no, 'ends_at', r.ends_at,
      'voted', (select coalesce(jsonb_agg(voter_id order by voter_id), '[]') from public.votes where round_id = r.id),
      'my_vote', (select guess_owner from public.votes where round_id = r.id and voter_id = v_me)));
    if v_host then   -- seul l'écran reçoit la vidéo, jamais le nom
      j := j || jsonb_build_object('media', jsonb_build_object('feed', s.feed, 'url', s.clean_url));
    end if;
  end if;

  if g.phase = 'reveal' then   -- le secret n'entre dans la réponse qu'ici
    j := j || jsonb_build_object('reveal', jsonb_build_object(
      'owner', s.owner_id, 'feed', s.feed, 'url', s.clean_url,
      'has_next',
        (g.max_rounds is null or g.max_rounds >
          (select count(*) from public.rounds x where x.room_id = p_room and x.status = 'revealed'))
        and exists (select 1 from public.submissions x where x.room_id = p_room
          and not exists (select 1 from public.rounds y where y.submission_id = x.id)),
      'votes', (select coalesce(jsonb_agg(jsonb_build_object(
          'voter', voter_id, 'owner', guess_owner, 'decoy', voter_id = s.owner_id
        ) order by voted_at), '[]') from public.votes where round_id = r.id),
      'points', (select coalesce(jsonb_agg(jsonb_build_object(
          'player', player_id, 'reason', reason, 'points', points)), '[]')
        from public.score_events where round_id = r.id)));
  end if;
  return j;
end $$;

-- ───────────────────────── Droits ─────────────────────────

revoke execute on all functions in schema public, private from public, anon, authenticated;
grant usage on schema private to authenticated;
grant execute on function private.can_listen(text) to authenticated;
grant execute on function
  public.create_room(int, int, int), public.join_room(text, text),
  public.release_player(uuid, uuid), public.remove_submission(uuid),
  public.start_round(uuid, int), public.add_time(uuid, int), public.cast_vote(uuid, int, uuid),
  public.reveal_round(uuid, int), public.void_round(uuid, int), public.finish_game(uuid),
  public.purge_room(uuid), public.get_room_state(uuid)
  to authenticated;
grant execute on function public.add_submission(uuid, uuid, public.feed, text, text) to service_role;

-- Temps réel : seuls les membres écoutent leur salon, aucun client n'émet.
create policy "room members listen" on realtime.messages for select to authenticated
  using (extension = 'broadcast' and private.can_listen((select realtime.topic())));
