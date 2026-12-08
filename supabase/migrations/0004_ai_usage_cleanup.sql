-- Keeps the privacy policy's promise that daily usage counts are kept for at most 60 days:
-- each counted request also deletes that user's counts older than 60 days. Safe to run more than once.
create or replace function public.use_ai_quota(uid text, d date, max_per_day integer) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  delete from ai_usage where user_id = uid and day < d - 60;
  insert into ai_usage (user_id, day, count) values (uid, d, 0) on conflict (user_id, day) do nothing;
  update ai_usage set count = count + 1 where user_id = uid and day = d and count < max_per_day returning count into n;
  return coalesce(n, -1);
end $$;

revoke all on function public.use_ai_quota(text, date, integer) from public, anon, authenticated;
