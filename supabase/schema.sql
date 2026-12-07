-- Family Budget Tracker — free Supabase backend
-- Run this once in Supabase SQL Editor for a new free project.
-- Security model: direct table access is denied to anon/authenticated.
-- The browser can only execute the RPC functions below. PINs are bcrypt-hashed.

create extension if not exists pgcrypto with schema public;

create table if not exists public.fbt_profiles (
  id text primary key,
  display_name text not null,
  role text not null check (role in ('mom', 'sibling', 'admin')),
  pin_hash text,
  created_at timestamptz not null default now()
);

create table if not exists public.fbt_sessions (
  token_hash text primary key,
  profile_id text not null references public.fbt_profiles(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.fbt_entries (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('sent', 'spent')),
  actor_id text not null references public.fbt_profiles(id),
  amount_centavos int not null check (amount_centavos > 0),
  entry_date date not null,
  category text,
  proof_type text,
  explanation text,
  proof_data_url text,
  is_example boolean not null default false,
  reviewed_by text references public.fbt_profiles(id),
  reviewed_at timestamptz,
  review_note text,
  voided_by text references public.fbt_profiles(id),
  voided_at timestamptz,
  void_note text,
  created_at timestamptz not null default now()
);

create table if not exists public.fbt_comments (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.fbt_entries(id) on delete cascade,
  author_id text not null references public.fbt_profiles(id),
  body text not null check (length(trim(body)) >= 1),
  created_at timestamptz not null default now()
);

create table if not exists public.fbt_reads (
  entry_id uuid not null references public.fbt_entries(id) on delete cascade,
  profile_id text not null references public.fbt_profiles(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (entry_id, profile_id)
);

create table if not exists public.fbt_meta (
  key text primary key,
  value jsonb not null
);

insert into public.fbt_profiles (id, display_name, role, pin_hash) values
  ('mom', 'Mom', 'mom', null),
  ('mau', 'Mau', 'sibling', null),
  ('maku', 'Maku', 'sibling', null),
  ('james', 'James', 'admin', null)
on conflict (id) do update
set display_name = excluded.display_name,
    role = excluded.role;

create index if not exists fbt_entries_entry_date_idx on public.fbt_entries(entry_date);
create index if not exists fbt_entries_actor_id_idx on public.fbt_entries(actor_id);
create index if not exists fbt_comments_entry_id_idx on public.fbt_comments(entry_id);

alter table public.fbt_profiles enable row level security;
alter table public.fbt_sessions enable row level security;
alter table public.fbt_entries enable row level security;
alter table public.fbt_comments enable row level security;
alter table public.fbt_reads enable row level security;
alter table public.fbt_meta enable row level security;

revoke all on table public.fbt_profiles, public.fbt_sessions, public.fbt_entries, public.fbt_comments, public.fbt_reads, public.fbt_meta from public, anon, authenticated;

create or replace function public.fbt_setup_status()
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_done boolean;
  v_profiles jsonb;
begin
  select coalesce((select (value->>'done')::boolean from public.fbt_meta where key = 'setup_done'), false)
         or coalesce((select bool_and(pin_hash is not null) from public.fbt_profiles), false)
    into v_done;

  select coalesce(jsonb_agg(
           jsonb_build_object('id', id, 'display_name', display_name, 'role', role)
           order by case id when 'mom' then 1 when 'mau' then 2 when 'maku' then 3 when 'james' then 4 else 5 end
         ), '[]'::jsonb)
    into v_profiles
    from public.fbt_profiles;

  return jsonb_build_object('setup_done', v_done, 'profiles', v_profiles);
end;
$fn$;

create or replace function public.fbt_setup_pins(p_mom_pin text, p_mau_pin text, p_maku_pin text, p_james_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
begin
  if (public.fbt_setup_status()->>'setup_done')::boolean then
    raise exception 'setup already done';
  end if;

  if p_mom_pin !~ '^[0-9]{4,8}$' or p_mau_pin !~ '^[0-9]{4,8}$' or p_maku_pin !~ '^[0-9]{4,8}$' or p_james_pin !~ '^[0-9]{4,8}$' then
    raise exception 'PIN must be 4-8 digits';
  end if;

  update public.fbt_profiles set pin_hash = crypt(p_mom_pin, gen_salt('bf', 8)) where id = 'mom';
  update public.fbt_profiles set pin_hash = crypt(p_mau_pin, gen_salt('bf', 8)) where id = 'mau';
  update public.fbt_profiles set pin_hash = crypt(p_maku_pin, gen_salt('bf', 8)) where id = 'maku';
  update public.fbt_profiles set pin_hash = crypt(p_james_pin, gen_salt('bf', 8)) where id = 'james';

  if not exists (select 1 from public.fbt_meta where key = 'seeded_v1') then
    insert into public.fbt_entries (kind, actor_id, amount_centavos, entry_date, explanation)
    values ('sent', 'mom', 213972, current_date, 'Starting budget from Mom');
    insert into public.fbt_meta (key, value) values ('seeded_v1', '{"done":true}'::jsonb);
  end if;

  insert into public.fbt_meta (key, value) values ('setup_done', '{"done":true}'::jsonb)
  on conflict (key) do update set value = excluded.value;

  return public.fbt_setup_status();
end;
$fn$;

create or replace function public.fbt_require_session(p_token text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_profile_id text;
begin
  if p_token is null or length(p_token) < 32 then
    raise exception 'invalid session';
  end if;

  select profile_id into v_profile_id
  from public.fbt_sessions
  where token_hash = encode(digest(p_token, 'sha256'), 'hex')
    and expires_at > now();

  if v_profile_id is null then
    raise exception 'invalid session';
  end if;

  return v_profile_id;
end;
$fn$;

create or replace function public.fbt_login(p_profile_id text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_profile public.fbt_profiles%rowtype;
  v_token text;
begin
  select * into v_profile
  from public.fbt_profiles
  where id = p_profile_id
    and pin_hash is not null
    and pin_hash = crypt(p_pin, pin_hash);

  if not found then
    raise exception 'invalid PIN';
  end if;

  v_token := encode(gen_random_bytes(32), 'hex');
  insert into public.fbt_sessions (token_hash, profile_id, expires_at)
  values (encode(digest(v_token, 'sha256'), 'hex'), v_profile.id, now() + interval '30 days');

  return jsonb_build_object(
    'token', v_token,
    'profile', jsonb_build_object('id', v_profile.id, 'display_name', v_profile.display_name, 'role', v_profile.role)
  );
end;
$fn$;

create or replace function public.fbt_get_state(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_me text;
  v_me_json jsonb;
  v_profiles jsonb;
  v_entries jsonb;
  v_comments jsonb;
  v_reads jsonb;
begin
  v_me := public.fbt_require_session(p_token);

  select jsonb_build_object('id', id, 'display_name', display_name, 'role', role)
    into v_me_json
    from public.fbt_profiles where id = v_me;

  select coalesce(jsonb_agg(
           jsonb_build_object('id', id, 'display_name', display_name, 'role', role)
           order by case id when 'mom' then 1 when 'mau' then 2 when 'maku' then 3 when 'james' then 4 else 5 end
         ), '[]'::jsonb)
    into v_profiles
    from public.fbt_profiles;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'id', id,
             'kind', kind,
             'actor_id', actor_id,
             'amount_centavos', amount_centavos,
             'entry_date', entry_date,
             'category', category,
             'proof_type', proof_type,
             'explanation', explanation,
             'has_proof', proof_data_url is not null,
             'is_example', is_example,
             'reviewed_by', reviewed_by,
             'reviewed_at', reviewed_at,
             'review_note', review_note,
             'voided_by', voided_by,
             'voided_at', voided_at,
             'void_note', void_note,
             'created_at', created_at
           ) order by entry_date desc, created_at desc
         ), '[]'::jsonb)
    into v_entries
    from public.fbt_entries;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'id', id,
             'entry_id', entry_id,
             'author_id', author_id,
             'body', body,
             'created_at', created_at
           ) order by created_at asc
         ), '[]'::jsonb)
    into v_comments
    from public.fbt_comments;

  select coalesce(jsonb_agg(
           jsonb_build_object('entry_id', entry_id, 'profile_id', profile_id, 'last_read_at', last_read_at)
         ), '[]'::jsonb)
    into v_reads
    from public.fbt_reads
    where profile_id = v_me;

  return jsonb_build_object(
    'me', v_me_json,
    'profiles', v_profiles,
    'entries', v_entries,
    'comments', v_comments,
    'reads', v_reads
  );
end;
$fn$;

create or replace function public.fbt_get_proof(p_token text, p_entry_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_entry public.fbt_entries%rowtype;
begin
  perform public.fbt_require_session(p_token);
  select * into v_entry from public.fbt_entries where id = p_entry_id;
  if not found then
    raise exception 'entry not found';
  end if;
  return jsonb_build_object(
    'proof_data_url', v_entry.proof_data_url,
    'proof_type', v_entry.proof_type,
    'explanation', v_entry.explanation,
    'amount_centavos', v_entry.amount_centavos,
    'entry_date', v_entry.entry_date,
    'category', v_entry.category,
    'actor_id', v_entry.actor_id
  );
end;
$fn$;

create or replace function public.fbt_add_money(p_token text, p_amount_centavos int, p_entry_date date, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_me text;
  v_role text;
  v_id uuid;
begin
  v_me := public.fbt_require_session(p_token);
  select role into v_role from public.fbt_profiles where id = v_me;
  if v_role not in ('mom', 'admin') then
    raise exception 'only Mom or James can add money';
  end if;
  if p_amount_centavos is null or p_amount_centavos <= 0 then
    raise exception 'amount must be greater than zero';
  end if;
  if p_entry_date is null then
    raise exception 'date is required';
  end if;

  insert into public.fbt_entries (kind, actor_id, amount_centavos, entry_date, explanation)
  values ('sent', v_me, p_amount_centavos, p_entry_date, coalesce(nullif(trim(p_note), ''), 'Money sent by Mom'))
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'ok', true);
end;
$fn$;

create or replace function public.fbt_add_spending(
  p_token text,
  p_amount_centavos int,
  p_entry_date date,
  p_category text,
  p_proof_type text,
  p_explanation text,
  p_proof_data_url text,
  p_is_example boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_me text;
  v_role text;
  v_id uuid;
begin
  v_me := public.fbt_require_session(p_token);
  select role into v_role from public.fbt_profiles where id = v_me;
  if v_me not in ('mau', 'maku', 'james') then
    raise exception 'only Mau, Maku, or James can add spending';
  end if;
  if p_amount_centavos is null or p_amount_centavos <= 0 then
    raise exception 'amount must be greater than zero';
  end if;
  if p_entry_date is null then
    raise exception 'date is required';
  end if;
  if p_category not in ('Groceries/Food', 'Snacks/Drinks', 'Transport', 'School/Work', 'Load/Data', 'Household', 'Medicine', 'Other') then
    raise exception 'invalid category';
  end if;
  if p_proof_type not in ('Receipt', 'Item photo', 'Payment screenshot', 'Ticket/Fare', 'Other proof') then
    raise exception 'invalid proof type';
  end if;
  if p_explanation is null or length(trim(p_explanation)) < 2 then
    raise exception 'explanation is required';
  end if;
  if p_proof_data_url is null or p_proof_data_url not like 'data:image/%' or length(p_proof_data_url) < 100 or length(p_proof_data_url) > 600000 then
    raise exception 'proof photo is required and must be a compressed image';
  end if;

  insert into public.fbt_entries (kind, actor_id, amount_centavos, entry_date, category, proof_type, explanation, proof_data_url, is_example)
  values ('spent', v_me, p_amount_centavos, p_entry_date, p_category, p_proof_type, trim(p_explanation), p_proof_data_url, coalesce(p_is_example, false))
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'ok', true);
end;
$fn$;

create or replace function public.fbt_mark_reviewed(p_token text, p_entry_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_me text;
  v_role text;
  v_note text;
begin
  v_me := public.fbt_require_session(p_token);
  select role into v_role from public.fbt_profiles where id = v_me;
  if v_role not in ('mom', 'admin') then
    raise exception 'only Mom or James can mark reviewed';
  end if;
  v_note := nullif(trim(coalesce(p_note, '')), '');

  update public.fbt_entries
  set reviewed_by = v_me, reviewed_at = now(), review_note = v_note
  where id = p_entry_id and kind = 'spent' and voided_at is null;
  if not found then
    raise exception 'entry not found or already voided';
  end if;

  if v_note is not null then
    insert into public.fbt_comments (entry_id, author_id, body) values (p_entry_id, v_me, v_note);
  end if;

  return jsonb_build_object('id', p_entry_id, 'ok', true);
end;
$fn$;

create or replace function public.fbt_void_entry(p_token text, p_entry_id uuid, p_note text, p_void boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_me text;
  v_role text;
  v_note text;
begin
  v_me := public.fbt_require_session(p_token);
  select role into v_role from public.fbt_profiles where id = v_me;
  if v_role not in ('mom', 'admin') then
    raise exception 'only Mom or James can void entries';
  end if;
  v_note := nullif(trim(coalesce(p_note, '')), '');

  if coalesce(p_void, true) then
    update public.fbt_entries
    set voided_by = v_me, voided_at = now(), void_note = v_note
    where id = p_entry_id and kind = 'spent';
  else
    update public.fbt_entries
    set voided_by = null, voided_at = null, void_note = null
    where id = p_entry_id and kind = 'spent';
  end if;
  if not found then
    raise exception 'entry not found';
  end if;

  if v_note is not null then
    insert into public.fbt_comments (entry_id, author_id, body) values (p_entry_id, v_me, v_note);
  end if;

  return jsonb_build_object('id', p_entry_id, 'ok', true);
end;
$fn$;

create or replace function public.fbt_add_comment(p_token text, p_entry_id uuid, p_body text, p_mark_reviewed boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_me text;
  v_role text;
  v_comment_id uuid;
  v_body text;
begin
  v_me := public.fbt_require_session(p_token);
  select role into v_role from public.fbt_profiles where id = v_me;
  v_body := trim(coalesce(p_body, ''));
  if length(v_body) < 1 then
    raise exception 'reply cannot be empty';
  end if;
  if not exists (select 1 from public.fbt_entries where id = p_entry_id) then
    raise exception 'entry not found';
  end if;

  insert into public.fbt_comments (entry_id, author_id, body)
  values (p_entry_id, v_me, v_body)
  returning id into v_comment_id;

  if coalesce(p_mark_reviewed, false) and v_role in ('mom', 'admin') then
    update public.fbt_entries
    set reviewed_by = v_me, reviewed_at = now(), review_note = v_body
    where id = p_entry_id and kind = 'spent' and voided_at is null;
  end if;

  insert into public.fbt_reads (entry_id, profile_id, last_read_at)
  values (p_entry_id, v_me, now())
  on conflict (entry_id, profile_id) do update set last_read_at = excluded.last_read_at;

  return jsonb_build_object('id', v_comment_id, 'ok', true);
end;
$fn$;

create or replace function public.fbt_mark_read(p_token text, p_entry_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_me text;
begin
  v_me := public.fbt_require_session(p_token);
  insert into public.fbt_reads (entry_id, profile_id, last_read_at)
  values (p_entry_id, v_me, now())
  on conflict (entry_id, profile_id) do update set last_read_at = excluded.last_read_at;
  return jsonb_build_object('ok', true);
end;
$fn$;

create or replace function public.fbt_load_examples(p_token text, p_examples jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_me text;
  v_role text;
  v_count int := 0;
  ex jsonb;
  c jsonb;
  v_entry_id uuid;
  v_reviewed_by text;
  v_voided boolean;
begin
  v_me := public.fbt_require_session(p_token);
  select role into v_role from public.fbt_profiles where id = v_me;
  if v_role not in ('mom', 'admin') then
    raise exception 'only Mom or James can load examples';
  end if;
  if p_examples is null or jsonb_typeof(p_examples) <> 'array' then
    raise exception 'examples must be a JSON array';
  end if;

  delete from public.fbt_entries where is_example = true;

  for ex in select * from jsonb_array_elements(p_examples) loop
    v_reviewed_by := nullif(ex->>'reviewed_by', '');
    v_voided := coalesce((ex->>'voided')::boolean, false);

    insert into public.fbt_entries (
      kind, actor_id, amount_centavos, entry_date, category, proof_type, explanation, proof_data_url,
      is_example, reviewed_by, reviewed_at, review_note, voided_by, voided_at, void_note
    ) values (
      'spent',
      ex->>'actor_id',
      (ex->>'amount_centavos')::int,
      (ex->>'entry_date')::date,
      ex->>'category',
      ex->>'proof_type',
      ex->>'explanation',
      ex->>'proof_data_url',
      true,
      v_reviewed_by,
      case when v_reviewed_by is not null then now() else null end,
      nullif(ex->>'review_note', ''),
      case when v_voided then v_me else null end,
      case when v_voided then now() else null end,
      nullif(ex->>'void_note', '')
    ) returning id into v_entry_id;

    for c in select * from jsonb_array_elements(coalesce(ex->'comments', '[]'::jsonb)) loop
      insert into public.fbt_comments (entry_id, author_id, body)
      values (v_entry_id, c->>'author_id', c->>'body');
    end loop;

    v_count := v_count + 1;
  end loop;

  return jsonb_build_object('count', v_count, 'ok', true);
end;
$fn$;

create or replace function public.fbt_clear_examples(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_me text;
  v_role text;
  v_count int;
begin
  v_me := public.fbt_require_session(p_token);
  select role into v_role from public.fbt_profiles where id = v_me;
  if v_role not in ('mom', 'admin') then
    raise exception 'only Mom or James can clear examples';
  end if;
  delete from public.fbt_entries where is_example = true;
  get diagnostics v_count = row_count;
  return jsonb_build_object('count', v_count, 'ok', true);
end;
$fn$;

create or replace function public.fbt_change_pin(p_token text, p_profile_id text, p_current_pin text, p_new_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_me text;
  v_target public.fbt_profiles%rowtype;
begin
  v_me := public.fbt_require_session(p_token);
  if p_new_pin !~ '^[0-9]{4,8}$' then
    raise exception 'PIN must be 4-8 digits';
  end if;
  select * into v_target from public.fbt_profiles where id = p_profile_id;
  if not found then
    raise exception 'profile not found';
  end if;

  if v_me <> 'james' then
    if p_profile_id <> v_me then
      raise exception 'you can change only your own PIN';
    end if;
    if v_target.pin_hash is null or v_target.pin_hash <> crypt(p_current_pin, v_target.pin_hash) then
      raise exception 'current PIN is incorrect';
    end if;
  end if;

  update public.fbt_profiles
  set pin_hash = crypt(p_new_pin, gen_salt('bf', 8))
  where id = p_profile_id;

  if p_profile_id = v_me then
    delete from public.fbt_sessions
    where profile_id = p_profile_id
      and token_hash <> encode(digest(p_token, 'sha256'), 'hex');
  else
    delete from public.fbt_sessions where profile_id = p_profile_id;
  end if;

  return jsonb_build_object('ok', true);
end;
$fn$;

revoke all on function public.fbt_setup_status() from public, anon, authenticated;
revoke all on function public.fbt_setup_pins(text, text, text, text) from public, anon, authenticated;
revoke all on function public.fbt_require_session(text) from public, anon, authenticated;
revoke all on function public.fbt_login(text, text) from public, anon, authenticated;
revoke all on function public.fbt_get_state(text) from public, anon, authenticated;
revoke all on function public.fbt_get_proof(text, uuid) from public, anon, authenticated;
revoke all on function public.fbt_add_money(text, int, date, text) from public, anon, authenticated;
revoke all on function public.fbt_add_spending(text, int, date, text, text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.fbt_mark_reviewed(text, uuid, text) from public, anon, authenticated;
revoke all on function public.fbt_void_entry(text, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.fbt_add_comment(text, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.fbt_mark_read(text, uuid) from public, anon, authenticated;
revoke all on function public.fbt_load_examples(text, jsonb) from public, anon, authenticated;
revoke all on function public.fbt_clear_examples(text) from public, anon, authenticated;
revoke all on function public.fbt_change_pin(text, text, text, text) from public, anon, authenticated;

grant execute on function public.fbt_setup_status() to anon;
grant execute on function public.fbt_setup_pins(text, text, text, text) to anon;
grant execute on function public.fbt_login(text, text) to anon;
grant execute on function public.fbt_get_state(text) to anon;
grant execute on function public.fbt_get_proof(text, uuid) to anon;
grant execute on function public.fbt_add_money(text, int, date, text) to anon;
grant execute on function public.fbt_add_spending(text, int, date, text, text, text, text, boolean) to anon;
grant execute on function public.fbt_mark_reviewed(text, uuid, text) to anon;
grant execute on function public.fbt_void_entry(text, uuid, text, boolean) to anon;
grant execute on function public.fbt_add_comment(text, uuid, text, boolean) to anon;
grant execute on function public.fbt_mark_read(text, uuid) to anon;
grant execute on function public.fbt_load_examples(text, jsonb) to anon;
grant execute on function public.fbt_clear_examples(text) to anon;
grant execute on function public.fbt_change_pin(text, text, text, text) to anon;
