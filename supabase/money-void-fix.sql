-- Family Budget Tracker — allow voiding money ('sent') entries too.
-- Run once in Supabase SQL Editor AFTER schema.sql + dad-profile.sql.
-- Parents/James can void a wrong money entry; balance excludes voided entries.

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
  if v_role not in ('mom', 'parent', 'admin') then
    raise exception 'only Mom, Dad, or James can void entries';
  end if;
  v_note := nullif(trim(coalesce(p_note, '')), '');

  if coalesce(p_void, true) then
    update public.fbt_entries
    set voided_by = v_me, voided_at = now(), void_note = v_note
    where id = p_entry_id;
  else
    update public.fbt_entries
    set voided_by = null, voided_at = null, void_note = null
    where id = p_entry_id;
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
