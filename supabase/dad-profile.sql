-- Family Budget Tracker — add Dad as a parent profile.
-- Run once in Supabase SQL Editor AFTER schema.sql. Idempotent-ish: safe to re-run
-- (re-running resets Dad's PIN to the placeholder below; set the real PIN privately
-- in the SQL Editor or via James's in-app PIN reset — never commit a real PIN).
-- Dad gets the same powers as Mom: add money, review, reply, void, examples.

alter table public.fbt_profiles drop constraint if exists fbt_profiles_role_check;
alter table public.fbt_profiles
  add constraint fbt_profiles_role_check check (role in ('mom', 'parent', 'sibling', 'admin'));

insert into public.fbt_profiles (id, display_name, role, pin_hash)
values ('dad', 'Dad', 'parent', crypt('CHANGE_ME_SET_REAL_PIN_PRIVATELY', gen_salt('bf', 8)))
on conflict (id) do update
set display_name = excluded.display_name,
    role = excluded.role,
    pin_hash = excluded.pin_hash;

-- Expand every ('mom', 'admin') role check to include 'parent'.
do $do$
declare
  r record;
  v_def text;
begin
  for r in
    select p.oid, p.proname
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname like 'fbt\_%'
  loop
    v_def := pg_get_functiondef(r.oid);
    if position('(''mom'', ''admin'')' in v_def) > 0 then
      v_def := replace(v_def, '(''mom'', ''admin'')', '(''mom'', ''parent'', ''admin'')');
      execute v_def;
      raise notice 'updated %', r.proname;
    end if;
  end loop;
end;
$do$;

-- Verify
select id, display_name, role, (pin_hash is not null) as has_pin
from public.fbt_profiles order by id;
