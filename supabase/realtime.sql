-- Family Budget Tracker — live updates via Supabase Realtime broadcast.
-- Run once in Supabase SQL Editor AFTER schema.sql.
-- Sends a tiny "change" ping (no family data) on the public channel
-- 'fbt-live' whenever entries or comments change. The app listens on the
-- websocket and refetches through the secure session RPCs.

create or replace function public.fbt_broadcast_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  perform realtime.send(
    jsonb_build_object('table', TG_TABLE_NAME),
    'change',
    'fbt-live',
    false
  );
  return coalesce(NEW, OLD);
end;
$fn$;

drop trigger if exists fbt_entries_broadcast on public.fbt_entries;
create trigger fbt_entries_broadcast
after insert or update or delete on public.fbt_entries
for each row execute function public.fbt_broadcast_change();

drop trigger if exists fbt_comments_broadcast on public.fbt_comments;
create trigger fbt_comments_broadcast
after insert or update or delete on public.fbt_comments
for each row execute function public.fbt_broadcast_change();
