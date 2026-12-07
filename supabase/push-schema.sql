-- Family Budget Tracker — Web Push subscriptions (PWA notifications)
-- Run this once in Supabase SQL Editor AFTER supabase/schema.sql.
-- Idempotent: safe to re-run.
-- Security model: same as schema.sql — direct table access is denied to
-- anon/authenticated. The browser can only execute the RPC functions below.
-- The send-push Edge Function reads subscriptions with the service role key.

create table if not exists public.fbt_push_subs (
  id uuid primary key default gen_random_uuid(),
  profile_id text not null references public.fbt_profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

create index if not exists fbt_push_subs_profile_id_idx on public.fbt_push_subs(profile_id);

alter table public.fbt_push_subs enable row level security;

revoke all on table public.fbt_push_subs from public, anon, authenticated;

create or replace function public.fbt_save_push_sub(p_token text, p_endpoint text, p_p256dh text, p_auth text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_me text;
begin
  v_me := public.fbt_require_session(p_token);

  if p_endpoint is null or length(trim(p_endpoint)) < 10 then
    raise exception 'invalid push endpoint';
  end if;
  if p_p256dh is null or length(trim(p_p256dh)) < 10 then
    raise exception 'invalid push key';
  end if;
  if p_auth is null or length(trim(p_auth)) < 5 then
    raise exception 'invalid push auth';
  end if;

  insert into public.fbt_push_subs (profile_id, endpoint, p256dh, auth)
  values (v_me, trim(p_endpoint), trim(p_p256dh), trim(p_auth))
  on conflict (endpoint) do update
  set profile_id = excluded.profile_id,
      p256dh = excluded.p256dh,
      auth = excluded.auth;

  return jsonb_build_object('ok', true);
end;
$fn$;

create or replace function public.fbt_delete_push_sub(p_token text, p_endpoint text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_me text;
  v_count int;
begin
  v_me := public.fbt_require_session(p_token);

  delete from public.fbt_push_subs
  where endpoint = trim(coalesce(p_endpoint, ''))
    and profile_id = v_me;
  get diagnostics v_count = row_count;

  return jsonb_build_object('ok', true, 'count', v_count);
end;
$fn$;

revoke all on function public.fbt_save_push_sub(text, text, text, text) from public, anon, authenticated;
revoke all on function public.fbt_delete_push_sub(text, text) from public, anon, authenticated;

grant execute on function public.fbt_save_push_sub(text, text, text, text) to anon;
grant execute on function public.fbt_delete_push_sub(text, text) to anon;
