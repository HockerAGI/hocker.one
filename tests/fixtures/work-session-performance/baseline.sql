-- Disposable PostgreSQL fixture. No production data or credentials.
-- Models only the columns, FK relationships and relevant RLS predicates
-- reviewed in the live catalog; auth.uid() is synthetic, not Supabase Auth.
do $$ begin
  if current_database() <> 'hocker_validation'
     or current_setting('server_version_num')::int <> 170006 then
    raise exception 'Expected disposable PostgreSQL 17.6 validation database';
  end if;
end $$;
create role authenticated nologin;
create role anon nologin;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;
create table public.fixture_users(id uuid primary key);
create table public.agi_runs(id uuid primary key);
create table public.agi_action_queue(id uuid primary key);
create table public.agi_tasks(
  id uuid primary key, project_id text not null,
  parent_run_id uuid references public.agi_runs(id)
);
-- Existing project-first index does not cover a global FK lookup.
create index agi_tasks_project_parent_fixture_idx on public.agi_tasks(project_id,parent_run_id);
create table public.hocker_work_sessions(
  id uuid primary key, project_id text not null,
  action_id uuid references public.agi_action_queue(id),
  created_by uuid references public.fixture_users(id),
  run_id uuid references public.agi_runs(id),
  task_id uuid references public.agi_tasks(id)
);
create table public.hocker_work_session_events(
  id uuid primary key, project_id text not null,
  actor_user_id uuid references public.fixture_users(id)
);
create table public.project_members(project_id text, user_id uuid, role text);
alter table public.project_members enable row level security;
alter table public.hocker_work_sessions enable row level security;
grant select on public.project_members to authenticated;
grant select,delete on public.hocker_work_sessions to authenticated;
-- Fixture membership visibility: only the caller's row. The live admin-read
-- branch does not affect the DELETE predicate's explicit caller-id equality.
create policy member_self_fixture on public.project_members
  for select to authenticated using (user_id = (select auth.uid()));
create policy hocker_work_sessions_select_member on public.hocker_work_sessions
  for select to authenticated using (
    exists(select 1 from public.project_members pm
      where pm.project_id=hocker_work_sessions.project_id and pm.user_id=auth.uid())
  );
create policy hocker_work_sessions_delete_owner on public.hocker_work_sessions
  for delete to authenticated using (
    exists(select 1 from public.project_members pm
      where pm.project_id=hocker_work_sessions.project_id
        and pm.user_id=auth.uid() and lower(pm.role)='owner')
  );
insert into public.project_members values
 ('fixture-a','00000000-0000-4000-8000-000000000001','Owner'),
 ('fixture-a','00000000-0000-4000-8000-000000000002','admin'),
 ('fixture-a','00000000-0000-4000-8000-000000000003','operator'),
 ('fixture-a','00000000-0000-4000-8000-000000000004','viewer'),
 ('fixture-b','00000000-0000-4000-8000-000000000005','owner');
insert into public.hocker_work_sessions(id,project_id) values
 ('10000000-0000-4000-8000-000000000001','fixture-a'),
 ('10000000-0000-4000-8000-000000000002','fixture-b');
