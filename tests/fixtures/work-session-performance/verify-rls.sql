-- Runs before and after the original SQL, and after reapplication.
-- Every case runs with a non-owner DB role, then rolls back fixture deletes.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $$ declare n int; begin
 delete from public.hocker_work_sessions where project_id='fixture-b';
 get diagnostics n=row_count; if n<>0 then raise exception 'cross-project delete allowed'; end if;
 delete from public.hocker_work_sessions where project_id='fixture-a';
 get diagnostics n=row_count; if n<>1 then raise exception 'owner delete denied'; end if;
end $$;
rollback;
begin;
set local role authenticated;
do $$ declare n int; uid text; begin
 foreach uid in array array[
  '00000000-0000-4000-8000-000000000002',
  '00000000-0000-4000-8000-000000000003',
  '00000000-0000-4000-8000-000000000004',
  '00000000-0000-4000-8000-000000000099',''
 ] loop
  perform set_config('request.jwt.claim.sub',uid,true);
  delete from public.hocker_work_sessions;
  get diagnostics n=row_count; if n<>0 then raise exception 'non-owner delete allowed'; end if;
 end loop;
end $$;
rollback;
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000005',true);
do $$ declare n int; begin
 delete from public.hocker_work_sessions where project_id='fixture-a';
 get diagnostics n=row_count; if n<>0 then raise exception 'reverse cross-project delete allowed'; end if;
 delete from public.hocker_work_sessions where project_id='fixture-b';
 get diagnostics n=row_count; if n<>1 then raise exception 'second owner delete denied'; end if;
end $$;
rollback;
begin;
set local role anon;
do $$ begin
 begin
  delete from public.hocker_work_sessions;
  raise exception 'anon delete allowed';
 exception when insufficient_privilege then null;
 end;
end $$;
rollback;
do $$ begin
 if (select count(*) from public.hocker_work_sessions)<>2 then
  raise exception 'fixture rows not restored';
 end if;
end $$;
select 'RLS fixture assertions passed' as result;
