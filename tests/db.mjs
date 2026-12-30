import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

/** Postgres embarqué + le strict minimum de Supabase, puis la vraie migration. */
export async function createDb() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema realtime;
    grant usage on schema public, auth, realtime to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table realtime.messages (topic text, extension text, event text, payload jsonb, private boolean);
    alter table realtime.messages enable row level security; grant select on realtime.messages to authenticated;
    create function realtime.topic() returns text language sql stable as $$ select current_setting('test.topic', true) $$;
    create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
      language sql as $$ insert into realtime.messages values (topic, 'broadcast', event, payload, private) $$;`);
  await db.exec(readFileSync(new URL("../supabase/migrations/0001_init.sql", import.meta.url), "utf8"));
  return db;
}
