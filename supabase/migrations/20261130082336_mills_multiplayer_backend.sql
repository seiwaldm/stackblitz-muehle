create table public.games (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references auth.users (id) on delete cascade,
  guest_id uuid references auth.users (id) on delete cascade,
  visibility text not null check (visibility in ('public', 'invite')),
  invite_code text,
  status text not null check (status in ('waiting', 'active', 'finished')),
  state jsonb not null,
  version integer not null default 0 check (version >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint games_distinct_players check (guest_id is null or guest_id <> host_id),
  constraint games_invite_code_visibility check (
    (visibility = 'invite' and invite_code is not null)
    or (visibility = 'public' and invite_code is null)
  ),
  constraint games_status_players check (
    (status = 'waiting' and guest_id is null)
    or (status in ('active', 'finished') and guest_id is not null)
  ),
  constraint games_state_object check (pg_catalog.jsonb_typeof(state) = 'object')
);

create unique index games_invite_code_unique
  on public.games (invite_code)
  where invite_code is not null;

create index games_quick_match_queue
  on public.games (created_at)
  where visibility = 'public' and status = 'waiting' and guest_id is null;

create unique index games_one_public_waiting_per_host
  on public.games (host_id)
  where visibility = 'public' and status = 'waiting' and guest_id is null;

create function public.quick_match_game(p_user_id uuid, p_initial_state jsonb)
returns setof public.games
language plpgsql
security invoker
set search_path = ''
as $$
declare
  matched_game public.games;
begin
  if p_user_id is null then
    raise exception 'A player ID is required.';
  end if;
  if p_initial_state is null or pg_catalog.jsonb_typeof(p_initial_state) <> 'object' then
    raise exception 'A valid initial game state is required.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('mills-quick-match', 0)
  );

  select *
    into matched_game
    from public.games
    where (host_id = p_user_id or guest_id = p_user_id)
      and status in ('waiting', 'active')
    order by updated_at desc
    limit 1
    for update;

  if found then
    return next matched_game;
    return;
  end if;

  select *
    into matched_game
    from public.games
    where visibility = 'public'
      and status = 'waiting'
      and guest_id is null
      and host_id <> p_user_id
    order by created_at asc
    limit 1
    for update;

  if found then
    update public.games
      set guest_id = p_user_id,
          status = 'active',
          state = p_initial_state,
          version = version + 1,
          updated_at = pg_catalog.now()
      where id = matched_game.id
      returning * into matched_game;
  else
    insert into public.games (
      host_id,
      visibility,
      status,
      state
    )
    values (
      p_user_id,
      'public',
      'waiting',
      p_initial_state
    )
    returning * into matched_game;
  end if;

  return next matched_game;
end
$$;

revoke all on function public.quick_match_game(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.quick_match_game(uuid, jsonb) to service_role;

alter table public.games enable row level security;

revoke all on table public.games from public, anon, authenticated;
grant select on table public.games to authenticated;
grant select, insert, update, delete on table public.games to service_role;

create policy "Players can read their games"
  on public.games
  for select
  to authenticated
  using ((select auth.uid()) in (host_id, guest_id));

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'games'
  ) then
    alter publication supabase_realtime add table public.games;
  end if;
end
$$;