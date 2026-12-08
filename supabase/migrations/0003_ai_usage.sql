-- Daily AI usage per user, so plan limits hold across all server instances.
-- Server-only (service-role key), like 0001 and 0002: RLS on, no policies.
create table if not exists public.ai_usage (
  user_id  text not null,
  day      date not null,
  count    integer not null default 0 check (count >= 0),
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;

-- Atomically counts one request if the user is under the limit. Returns the new count, or -1 when over.
create or replace function public.use_ai_quota(uid text, d date, max_per_day integer) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  insert into ai_usage (user_id, day, count) values (uid, d, 0) on conflict (user_id, day) do nothing;
  update ai_usage set count = count + 1 where user_id = uid and day = d and count < max_per_day returning count into n;
  return coalesce(n, -1);
end $$;

revoke all on function public.use_ai_quota(text, date, integer) from public, anon, authenticated;

-- Optional housekeeping: delete rows older than 60 days now and then.
-- delete from public.ai_usage where day < current_date - 60;
