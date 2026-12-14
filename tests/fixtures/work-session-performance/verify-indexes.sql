-- Exact table, index, leading key and validity, not only name existence.
do $$ declare
 target record;
 found_count int;
begin
 for target in select * from (values
  ('agi_tasks','parent_run_id','agi_tasks_parent_run_id_idx'),
  ('hocker_work_session_events','actor_user_id','hocker_work_session_events_actor_user_id_idx'),
  ('hocker_work_sessions','action_id','hocker_work_sessions_action_id_idx'),
  ('hocker_work_sessions','created_by','hocker_work_sessions_created_by_idx'),
  ('hocker_work_sessions','run_id','hocker_work_sessions_run_id_idx'),
  ('hocker_work_sessions','task_id','hocker_work_sessions_task_id_idx')
 ) as t(tab,col,idx) loop
  select count(*) into found_count
  from pg_index i
  join pg_class tbl on tbl.oid=i.indrelid
  join pg_class ix on ix.oid=i.indexrelid
  join pg_namespace ns on ns.oid=tbl.relnamespace
  join pg_attribute a on a.attrelid=tbl.oid and a.attnum=i.indkey[0]
  where ns.nspname='public' and tbl.relname=target.tab
    and ix.relname=target.idx and a.attname=target.col
    and i.indisvalid and i.indisready and i.indnkeyatts=1
    and i.indpred is null and i.indexprs is null;
  if found_count<>1 then raise exception 'Index contract failed: %', target.idx; end if;
 end loop;
 if not exists(select 1 from pg_policies
    where schemaname='public' and tablename='hocker_work_sessions'
      and policyname='hocker_work_sessions_delete_owner'
      and cmd='DELETE' and roles=array['authenticated']::name[]
      and permissive='PERMISSIVE' and qual ilike '%select auth.uid()%') then
  raise exception 'Owner policy contract failed';
 end if;
end $$;
select 'Six index contracts and optimized policy passed' as result;
