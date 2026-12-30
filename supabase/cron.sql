-- À lancer une fois dans l'éditeur SQL, après avoir activé l'extension pg_cron.
select cron.schedule('purge-expired-rooms', '17 * * * *',
  $job$ delete from public.rooms where expires_at < now() $job$);
-- Comptes anonymes de plus de 7 jours
select cron.schedule('purge-anonymous-users', '43 4 * * *',
  $job$ delete from auth.users where is_anonymous and created_at < now() - interval '7 days' $job$);
