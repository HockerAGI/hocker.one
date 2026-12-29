-- DISPOSABLE POSTGRESQL LAB ONLY. Not a Supabase migration or live endpoint.
-- Models schema/role separation and atomic persistence, not Ed25519 or AAL2.
-- A future production migration needs separate Owner approval, a real isolated
-- verifier principal, independently reviewed source snapshots and lock design.
begin;
do $$ begin
  if current_database() <> 'hocker_vertx_validation'
     or current_setting('server_version_num')::int <> 170006 then
    raise exception 'VERTX_LAB_ONLY';
  end if;
end $$;
create role hocker_vertx_txn_lab nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
-- Separate fixed-argument snapshot/lock owner. The coordinated gate needs
-- only SELECT under RLS; no MAINTAIN/DML, login or membership.
create role hocker_vertx_lock_lab nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
create schema vertx_lab;
revoke all on schema vertx_lab from public, anon, authenticated, service_role;
grant usage, create on schema vertx_lab to hocker_vertx_txn_lab, hocker_vertx_lock_lab;
-- The private journal is not a second queue or review store. It only records
-- the one-use transaction binding, conservatively retaining expired attempts.
create table vertx_lab.consumption (
  proposal_id uuid primary key,
  challenge_id uuid not null unique,
  nonce text not null unique check(nonce ~ '^[a-f0-9]{64}$' and nonce !~ '^0+$'),
  task_id uuid not null unique,
  run_id uuid not null unique,
  reservation_input jsonb not null,
  reservation_payload jsonb not null,
  reservation_sha256 text not null check(reservation_sha256 ~ '^[a-f0-9]{64}$'),
  expected_snapshot jsonb not null,
  created_at timestamptz not null,
  expires_at timestamptz not null check(expires_at>created_at),
  consumed_at timestamptz,
  receipt_sha256 text check(receipt_sha256 ~ '^[a-f0-9]{64}$'),
  check ((consumed_at is null and receipt_sha256 is null) or
         (consumed_at>=created_at and consumed_at<expires_at and receipt_sha256 is not null))
);
revoke all on table vertx_lab.consumption from public, anon, authenticated, service_role;
grant select, insert, update on table vertx_lab.consumption to hocker_vertx_txn_lab;
-- Neither role has login, membership, BYPASSRLS or a public RPC. The
-- snapshot owner needs SELECT only; the gate uses transaction advisory locks,
-- so MAINTAIN and DML are removed. The transaction owner cannot directly
-- access learning/membership tables at all.
grant select on public.agi_learning_events, public.agi_learning_reviews,
  public.agi_memory_mirror, public.project_members, public.agi_tasks,
  public.agi_runs to hocker_vertx_lock_lab;
grant select, insert on public.agi_tasks, public.agi_runs to hocker_vertx_txn_lab;
grant update(status,output,evidence,result_hash,completed_at,updated_at,last_heartbeat_at)
  on public.agi_tasks to hocker_vertx_txn_lab;
grant update(status,output,evidence,result_hash,finished_at)
  on public.agi_runs to hocker_vertx_txn_lab;
-- These policies apply ONLY to the disposable fixture. Production RLS and
-- role grants must be separately reconciled; do not copy this DDL as a migration.
do $$
declare tab text;
begin
  foreach tab in array array['agi_learning_events','agi_learning_reviews','agi_memory_mirror','project_members','agi_tasks','agi_runs'] loop
    execute format('alter table public.%I enable row level security',tab);
    execute format('create policy vertx_lab_lock_read on public.%I for select to hocker_vertx_lock_lab using (project_id=%L)',tab,'hocker-one');
  end loop;
end $$;
create policy vertx_lab_task_read on public.agi_tasks for select to hocker_vertx_txn_lab using (project_id='hocker-one');
create policy vertx_lab_run_read on public.agi_runs for select to hocker_vertx_txn_lab using (project_id='hocker-one');
create policy vertx_lab_task_insert on public.agi_tasks for insert to hocker_vertx_txn_lab with check (
  project_id='hocker-one' and agi_id='vertx' and assigned_to='vertx' and status='working'
  and exists(select 1 from vertx_lab.consumption c where c.task_id=agi_tasks.id and c.reservation_input=agi_tasks.input
    and c.reservation_payload=agi_tasks.payload and c.consumed_at is null));
create policy vertx_lab_run_insert on public.agi_runs for insert to hocker_vertx_txn_lab with check (
  project_id='hocker-one' and agi_id='vertx' and status='running'
  and exists(select 1 from vertx_lab.consumption c where c.run_id=agi_runs.id and c.task_id=agi_runs.task_id
    and c.reservation_input=agi_runs.input and c.consumed_at is null));
create policy vertx_lab_task_update on public.agi_tasks for update to hocker_vertx_txn_lab using (
  project_id='hocker-one' and agi_id='vertx' and exists(select 1 from vertx_lab.consumption c where c.task_id=agi_tasks.id))
  with check (project_id='hocker-one' and agi_id='vertx' and exists(select 1 from vertx_lab.consumption c where c.task_id=agi_tasks.id));
create policy vertx_lab_run_update on public.agi_runs for update to hocker_vertx_txn_lab using (
  project_id='hocker-one' and agi_id='vertx' and exists(select 1 from vertx_lab.consumption c where c.run_id=agi_runs.id and c.task_id=agi_runs.task_id))
  with check (project_id='hocker-one' and agi_id='vertx' and exists(select 1 from vertx_lab.consumption c where c.run_id=agi_runs.id and c.task_id=agi_runs.task_id));

-- Canonical JSON serialization for this ASCII-key, integer/string/bool/null
-- contract. A fixture compares hashes with the released Node contract.
create function vertx_lab.canonical_json(p jsonb) returns text
language plpgsql immutable strict
set search_path = pg_catalog
as $$
declare r text;
begin
  case jsonb_typeof(p)
    when 'object' then
      select '{' || coalesce(string_agg(to_json(k)::text || ':' || vertx_lab.canonical_json(v), ',' order by k collate "C"),'') || '}'
       into r from jsonb_each(p) as q(k,v);
    when 'array' then
      select '[' || coalesce(string_agg(vertx_lab.canonical_json(v), ',' order by n),'') || ']'
       into r from jsonb_array_elements(p) with ordinality as q(v,n);
    else r:=p::text;
  end case;
  return r;
end $$;
create function vertx_lab.hash_json(p jsonb) returns text
language sql immutable strict set search_path = pg_catalog
as $$ select encode(sha256(convert_to(vertx_lab.canonical_json(p),'UTF8')),'hex') $$;

-- Signed v1 transcript uses the released fixed JSON.stringify key order.
create function vertx_lab.transcript_hash(p jsonb) returns text
language sql immutable strict set search_path = pg_catalog
as $$
  select case when (select count(*) from jsonb_object_keys(p))=count(*) and bool_and(p ? k)
    then encode(sha256(convert_to('{'||string_agg(to_json(k)::text||':'||vertx_lab.canonical_json(p->k),',' order by n)||'}','UTF8')),'hex') end
    from unnest(array['version','algorithm','project_id','issuer','subject','audience','purpose','key_fingerprint','signer_revision',
      'challenge_id','nonce','issued_at','expires_at','reviewer_task_id','reviewer_run_id','proposal_id','proposal_digest','predecessor_id',
      'predecessor_digest','receipt_hash','syntia_task_id','syntia_run_id','input_sha256','result_hash','source_url','receipt_observed_at',
      'source_observed_at','source_expires_at','document_sha256','passages_sha256','claims_sha256','correction_sha256',
      'correction_review_receipt_url','original_semantic_quality','decision','publication_authority']) with ordinality as q(k,n)
$$;

-- A shared service role or generic SECURITY DEFINER finalizer (even if owned
-- by postgres) cannot touch RESERVED rows. Only this NOLOGIN transaction
-- function owner has the narrow role identity. Guard uses OLD AND NEW and
-- relation to the task, so removing markers or starting an extra run fails.
-- No session GUC or caller JSON acts as a role override.
create function vertx_lab.row_guard() returns trigger
language plpgsql security invoker set search_path = pg_catalog
as $$
declare reserved boolean:=false;
begin
  if tg_table_name='agi_tasks' then
    if tg_op<>'INSERT' then
      reserved:=coalesce(old.idempotency_key like 'vertx-sre-durable-receipt-v1:%',false)
        or coalesce(old.input->>'version'='vertx-sre-durable-receipt-v1',false)
        or coalesce(old.payload->>'source'='vertx-sre-durable-receipt-v1',false);
    end if;
    if tg_op<>'DELETE' then
      reserved:=reserved or coalesce(new.idempotency_key like 'vertx-sre-durable-receipt-v1:%',false)
        or coalesce(new.input->>'version'='vertx-sre-durable-receipt-v1',false)
        or coalesce(new.payload->>'source'='vertx-sre-durable-receipt-v1',false);
    end if;
  elsif tg_table_name='agi_runs' then
    if tg_op<>'INSERT' then
      reserved:=coalesce(old.input->>'version'='vertx-sre-durable-receipt-v1',false) or exists(
        select 1 from public.agi_tasks t where t.id=old.task_id and
        (t.idempotency_key like 'vertx-sre-durable-receipt-v1:%' or t.input->>'version'='vertx-sre-durable-receipt-v1' or t.payload->>'source'='vertx-sre-durable-receipt-v1'));
    end if;
    if tg_op<>'DELETE' then
      reserved:=reserved or coalesce(new.input->>'version'='vertx-sre-durable-receipt-v1',false) or exists(
        select 1 from public.agi_tasks t where t.id=new.task_id and
        (t.idempotency_key like 'vertx-sre-durable-receipt-v1:%' or t.input->>'version'='vertx-sre-durable-receipt-v1' or t.payload->>'source'='vertx-sre-durable-receipt-v1'));
    end if;
  else
    raise exception 'VERTX_WRONG_GUARD_TABLE';
  end if;
  if reserved and current_user<>'hocker_vertx_txn_lab' then
    raise exception 'VERTX_DEDICATED_TRANSACTION_REQUIRED';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
create trigger vertx_lab_task_guard before insert or update or delete on public.agi_tasks
for each row execute function vertx_lab.row_guard();
create trigger vertx_lab_run_guard before insert or update or delete on public.agi_runs
for each row execute function vertx_lab.row_guard();

-- LAB coordination: every ordinary DML writer takes a shared, transaction-
-- lifetime advisory lock before touching any of the six predicate tables.
-- A fixed key pair (positive int32, database scoped, dedicated to this lab)
-- is intentionally global to this one lab subject: unrelated writers can
-- overlap with each other, but all may be denied briefly during VERTX.
-- Use TRY rather than wait for ordinary writes: an existing generic RPC can
-- have acquired a SELECT FOR UPDATE row lock before this trigger, and waiting
-- for VERTX's exclusive gate would risk a lock-order cycle. Busy is an explicit
-- rollback/conflict, NOT eligibility or authorization. No automatic retry.
-- The row fallback and ALWAYS mode also defend against statement-trigger
-- omission in row-oriented paths; trusted DDL/trigger owners, partitions,
-- replication and production-wide collision/lock-timeout review remain out
-- of scope. This is not a migration or an identity/permission activation.
create function vertx_lab.writer_coordination() returns trigger
language plpgsql security invoker set search_path = pg_catalog
as $$
begin
  -- Dedicated writes already hold the exclusive gate. Do NOT try to acquire
  -- a weaker lock behind queued exclusive contenders: verify the actual gate
  -- and exact NOLOGIN function-owner role instead. No caller-supplied flag.
  if current_user='hocker_vertx_txn_lab' then
    if not exists(select 1 from pg_locks where locktype='advisory' and pid=pg_backend_pid()
      and classid=1447384148::oid and objid=552001::oid and objsubid=2
      and mode='ExclusiveLock' and granted) then
      raise exception 'VERTX_COORDINATION_REQUIRED';
    end if;
  elsif not pg_try_advisory_xact_lock_shared(1447384148,552001) then
    raise exception using errcode='55P03',message='VERTX_COORDINATION_BUSY';
  end if;
  if tg_level='STATEMENT' then return null; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;

-- TRUNCATE obtains ACCESS EXCLUSIVE before its statement trigger and cannot
-- participate in this DML protocol. Deny it unconditionally on predicate
-- tables; trusted schema maintenance requires a separate quiescence plan.
create function vertx_lab.truncate_guard() returns trigger
language plpgsql security invoker set search_path = pg_catalog
as $$
begin
  raise exception 'VERTX_RESERVED_TRUNCATE_DENIED';
end $$;
do $$
declare tab text;
begin
  foreach tab in array array['agi_learning_events','agi_learning_reviews','agi_memory_mirror','project_members','agi_tasks','agi_runs'] loop
    execute format('create trigger vertx_lab_coord_statement before insert or update or delete on public.%I for each statement execute function vertx_lab.writer_coordination()',tab);
    execute format('create trigger vertx_lab_coord_row before insert or update or delete on public.%I for each row execute function vertx_lab.writer_coordination()',tab);
    execute format('create trigger vertx_lab_truncate_guard before truncate on public.%I for each statement execute function vertx_lab.truncate_guard()',tab);
    execute format('alter table public.%I enable always trigger vertx_lab_coord_statement',tab);
    execute format('alter table public.%I enable always trigger vertx_lab_coord_row',tab);
    execute format('alter table public.%I enable always trigger vertx_lab_truncate_guard',tab);
  end loop;
end $$;
alter table public.agi_tasks enable always trigger vertx_lab_task_guard;
alter table public.agi_runs enable always trigger vertx_lab_run_guard;

-- Keep SQL's persisted-text alias detection at least as strict as the
-- existing TS reserved-input predicate (ECMAScript trim incl. Unicode
-- whitespace). A marker under any source is conflicting, not only SRE.
create function vertx_lab.reserved_event_alias(p_key text,p_submitter text,p_evidence jsonb) returns boolean
language sql immutable set search_path = pg_catalog
as $$
  select coalesce(btrim(p_key,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') like 'specialist.research.sre-monitoring.renewal.%',false)
    or coalesce(btrim(p_key,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') like 'specialist.research.syntia-refresh.v1.%',false)
    or coalesce(btrim(p_submitter,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') in ('specialist-sre-renewal-v1','syntia-source-refresh-v1'),false)
    or p_evidence#>'{specialist_research,renewal}' is not null
    or p_evidence#>'{specialist_research,syntia_refresh}' is not null
$$;

-- Obtain a fresh snapshot only after the exclusive gate defeats concurrent
-- shared-writer transactions (including absent-row predicates). The two
-- dedicated operations must start without a held gate: a prior shared writer
-- transaction must not upgrade, and a caller-held session lock is not proof.
create function vertx_lab.lock_subject() returns jsonb
language plpgsql security definer set search_path = pg_catalog
as $$
declare v_event public.agi_learning_events%rowtype;
declare v_predecessor public.agi_learning_events%rowtype;
declare v_task public.agi_tasks%rowtype;
declare v_run public.agi_runs%rowtype;
begin
  -- A repeatable-read/serializable transaction may retain a snapshot from
  -- before lock acquisition. Require READ COMMITTED at the helper boundary.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'VERTX_ISOLATION_NOT_SUPPORTED'; end if;
  -- pg_locks uses classid/objid for the two-int advisory key and objsubid=2.
  -- Reject before requesting exclusive: no shared-to-exclusive lock upgrade,
  -- same-transaction repeat or externally preheld session lock is accepted.
  if exists(select 1 from pg_locks where locktype='advisory' and pid=pg_backend_pid()
    and classid=1447384148::oid and objid=552001::oid and objsubid=2 and granted) then
    raise exception 'VERTX_COORDINATION_PREHELD';
  end if;
  perform pg_advisory_xact_lock(1447384148,552001);
  -- Volatile READ COMMITTED statements below obtain fresh snapshots only after
  -- earlier writer transactions complete. The gate remains through commit.
  select * into strict v_event from public.agi_learning_events
   where id='c5a04fea-ea01-54ae-8a4a-21c261f69fc7'::uuid;
  select * into strict v_predecessor from public.agi_learning_events
   where id=(v_event.evidence#>>'{specialist_research,renewal,predecessor_id}')::uuid;
  select * into strict v_task from public.agi_tasks
   where id='5e163aca-bc7f-4a3f-9994-1690abf3f871'::uuid;
  select * into strict v_run from public.agi_runs
   where id='f0532101-9e2f-496a-a554-6072ed7f3e2a'::uuid;
  -- All comparisons reject NULL as well as discrepancies. These are
  -- structural DB checks in addition to the independently verified #552
  -- source semantics and exact server-trusted snapshots, not their replacement.
  if (v_event.project_id='hocker-one' and v_predecessor.project_id='hocker-one'
    and v_event.source_agi_id='syntia' and v_predecessor.source_agi_id='syntia'
    and v_event.source_url='https://sre.google/workbook/monitoring/'
    and v_predecessor.source_url=v_event.source_url
    and v_event.official_source and v_predecessor.official_source
    and v_event.learning_category='specialist_research' and v_predecessor.learning_category='specialist_research'
    and v_event.status='pending_review' and v_predecessor.status='pending_review'
    and v_event.reviewed_by is null and v_event.reviewed_at is null
    and v_predecessor.reviewed_by is null and v_predecessor.reviewed_at is null
    and v_event.requires_owner_approval and not v_event.contains_sensitive_data
    and v_event.applies_to_agi_ids @> array['nova','hostia'] and cardinality(v_event.applies_to_agi_ids)=2
    and v_event.submitted_by='specialist-sre-renewal-v1'
    and v_event.canonical_memory_key like 'specialist.research.sre-monitoring.renewal.%'
    and v_event.evidence#>>'{specialist_research,source_id}'='sre-monitoring'
    and v_event.evidence#>>'{specialist_research,approved}'='false'
    and v_event.evidence#>>'{specialist_research,renewal,version}'='specialist-sre-renewal-v1'
    and v_event.evidence#>>'{specialist_research,renewal,approved}'='false'
    and v_event.evidence#>>'{specialist_research,renewal,published}'='false'
    and v_event.source_hash ~ '^[a-f0-9]{64}$'
    and v_event.expires_at is not null and v_predecessor.expires_at is not null
    and v_predecessor.expires_at<=v_event.created_at
    and v_task.project_id='hocker-one' and v_task.agi_id='syntia'
    and v_task.idempotency_key='syntia-specialist-sre-renewal-review-v1:owner-once'
    and v_task.status='completed' and v_task.error is null and v_task.attempt_count=1 and v_task.max_attempts=1
    and v_task.created_by is not null
    and v_run.project_id='hocker-one' and v_run.agi_id='syntia'
    and v_run.task_id=v_task.id and v_run.status='completed' and v_run.error is null and v_run.attempt=1
    and v_task.input=v_run.input and v_task.output=v_run.output and v_task.evidence=v_run.evidence
    and v_task.result_hash='2ef66a1c0add3cde42e2cbc01833cecf51ed8f9785469736fb921d214077baf5'
    and v_run.result_hash=v_task.result_hash
    and vertx_lab.hash_json(v_task.input)='07df379cf9c6152891d69bb96471bf8900720a1bfdb2dab78041176b6205d72f'
    and vertx_lab.hash_json(v_task.output)=v_task.result_hash
    and v_task.input->>'proposal_id'=v_event.id::text
    and v_task.input->>'proposal_digest'='516b36c75e8e5c1e2edb608b376a519dd0e98ff1226c1c9861de783ee484a32e'
    and v_task.input->>'receipt_hash'='b963ec42d35b3bae761b46c5ddb847eb0d72cf23a57ff12419cb19aec0746aaf'
    and v_task.input->>'predecessor_id'=v_predecessor.id::text
    and v_event.evidence#>>'{specialist_research,renewal,predecessor_digest}'=v_task.input->>'predecessor_digest'
    and v_run.worker_id is not null
    and exists(select 1 from public.project_members m where m.project_id='hocker-one' and m.user_id=v_task.created_by and lower(m.role)='owner')
    and (select count(*) from public.agi_runs r where r.task_id=v_task.id)=1
    and not exists(select 1 from public.agi_learning_events e where e.project_id='hocker-one' and e.id<>v_event.id and
       (e.canonical_memory_key=v_event.canonical_memory_key or e.source_hash=v_event.source_hash or
        e.id in('ef0e68f9-565c-54b6-80b2-b8997fb34357'::uuid,'9ffcb0b5-3608-535c-86c0-415d397bc6a7'::uuid,
          '290f262b-fbdd-5510-8788-cb87878d7c3c'::uuid,'77564d75-fbbd-5fd0-81a3-271f0560ad5e'::uuid) or
        vertx_lab.reserved_event_alias(e.canonical_memory_key,e.submitted_by,e.evidence) or
        (e.source_url=v_event.source_url and e.official_source and e.applies_to_agi_ids && v_event.applies_to_agi_ids and e.created_at>=v_event.created_at)))
    and not exists(select 1 from public.agi_learning_reviews r where r.project_id='hocker-one' and r.learning_event_id in(v_event.id,v_predecessor.id))
    and not exists(select 1 from public.agi_memory_mirror r where r.project_id='hocker-one' and
      (r.learning_event_id in(v_event.id,v_predecessor.id) or r.source_hash=v_event.source_hash or r.canonical_memory_key=v_event.canonical_memory_key))
  ) is not true then raise exception 'VERTX_SUBJECT_INELIGIBLE'; end if;
  return jsonb_build_object('proposal',to_jsonb(v_event),'predecessor',to_jsonb(v_predecessor),
    'syntia_task',to_jsonb(v_task),'syntia_run',to_jsonb(v_run));
end $$;

-- The reserved input is a server-trusted, locally built contract, not a
-- body-supplied credential or proof. No caller is granted this function.
create function vertx_lab.reserve(
  p_expected jsonb, p_input jsonb, p_payload jsonb, p_reservation_sha256 text
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
declare actual jsonb;
declare c jsonb;
declare v_now timestamptz;
declare issued timestamptz;
declare expires timestamptz;
declare v_proposal uuid;
declare v_task_id uuid;
declare v_run_id uuid;
declare v_challenge_id uuid;
declare v_owner_id uuid;
declare worker_nonce uuid;
begin
  actual:=vertx_lab.lock_subject();
  if actual is distinct from p_expected then raise exception 'VERTX_SNAPSHOT_CHANGED'; end if;
  c:=p_input->'challenge';
  if (jsonb_typeof(p_input)='object' and jsonb_typeof(c)='object'
     and (select count(*) from jsonb_object_keys(p_input))=18
     and (select count(*) from jsonb_object_keys(c))=6
     and p_input @> '{"version":"vertx-sre-durable-receipt-v1","project_id":"hocker-one","reviewer_agi_id":"vertx","owner_aal2_required":true,"no_auto_dispatch":true,"no_external_actions":true,"publication_authority":false}'::jsonb
     and p_payload='{"source":"vertx-sre-durable-receipt-v1","no_auto_dispatch":true,"no_external_actions":true,"transaction_gate":"dedicated_transaction_required"}'::jsonb
     and p_input->>'proposal_id'=actual#>>'{proposal,id}'
     and p_input->>'proposal_digest'=actual#>>'{syntia_task,input,proposal_digest}'
     and p_input->>'owner_id'=actual#>>'{syntia_task,created_by}'
     and p_input->>'idempotency_key'='vertx-sre-durable-receipt-v1:'||(p_input->>'proposal_id')||':one-time'
     and p_input->>'worker_id' ~ '^vertx-independent:[a-f0-9-]{36}$'
     and p_input->>'worker_id'<>actual#>>'{syntia_run,worker_id}'
     and p_input->>'provider' ~ '^[a-zA-Z0-9._:/@-]{1,100}$'
     and p_input->>'model' ~ '^[a-zA-Z0-9._:/@-]{1,180}$'
     and p_input->>'key_fingerprint' ~ '^[a-f0-9]{64}$'
     and p_input->>'signer_revision' ~ '^[a-f0-9]{40}$' and p_input->>'signer_revision' !~ '^0+$'
     and p_input->>'subject_sha256' ~ '^[a-f0-9]{64}$'
     and c->>'nonce' ~ '^[a-f0-9]{64}$' and c->>'nonce' !~ '^0+$'
     and c->>'issued_at' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
     and c->>'expires_at' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
     and p_reservation_sha256=vertx_lab.hash_json(jsonb_build_object('input',p_input,'payload',p_payload))
  ) is not true then raise exception 'VERTX_RESERVATION_INVALID'; end if;
  v_proposal:=(p_input->>'proposal_id')::uuid;
  v_owner_id:=(p_input->>'owner_id')::uuid;
  v_task_id:=(c->>'reviewer_task_id')::uuid;
  v_run_id:=(c->>'reviewer_run_id')::uuid;
  v_challenge_id:=(c->>'challenge_id')::uuid;
  worker_nonce:=substring(p_input->>'worker_id' from 19)::uuid;
  issued:=(c->>'issued_at')::timestamptz; expires:=(c->>'expires_at')::timestamptz;
  if (v_task_id::text=c->>'reviewer_task_id' and v_run_id::text=c->>'reviewer_run_id' and v_challenge_id::text=c->>'challenge_id'
     and ('vertx-independent:'||worker_nonce::text)=p_input->>'worker_id'
     and (select count(distinct i) from unnest(array[v_task_id,v_run_id,v_challenge_id,v_proposal,v_owner_id,worker_nonce,
       (actual#>>'{predecessor,id}')::uuid,(actual#>>'{syntia_task,id}')::uuid,(actual#>>'{syntia_run,id}')::uuid]) i
       where i<>'00000000-0000-0000-0000-000000000000'::uuid)=9
     and not exists(select 1 from vertx_lab.consumption j where j.proposal_id=v_proposal or j.challenge_id=v_challenge_id or j.nonce=c->>'nonce' or j.task_id=v_task_id or j.run_id=v_run_id)
     and not exists(select 1 from public.agi_tasks t where t.id=v_task_id or (t.project_id='hocker-one' and t.idempotency_key=p_input->>'idempotency_key'))
     and not exists(select 1 from public.agi_runs r where r.id=v_run_id or r.task_id=v_task_id)
  ) is not true then raise exception 'VERTX_CONFLICT_OR_REPLAY'; end if;
  -- Trusted DB wall clock AFTER table and subject locks, not now().
  v_now:=clock_timestamp();
  if ((actual#>>'{proposal,valid_from}')::timestamptz<=issued and issued<=v_now and v_now<expires
    and expires<= (actual#>>'{proposal,expires_at}')::timestamptz
    and expires-issued<=interval '5 minutes') is not true then
    raise exception 'VERTX_EXPIRED_OR_CLOCK_INVALID'; end if;
  insert into vertx_lab.consumption(proposal_id,challenge_id,nonce,task_id,run_id,reservation_input,reservation_payload,reservation_sha256,
    expected_snapshot,created_at,expires_at)
    values(v_proposal,v_challenge_id,c->>'nonce',v_task_id,v_run_id,p_input,p_payload,p_reservation_sha256,actual,v_now,expires);
  insert into public.agi_tasks(id,project_id,agi_id,assigned_to,title,created_by,task_type,status,idempotency_key,
    attempt_count,max_attempts,requires_approval,write_policy,payload,input,output,evidence,lock_owner,created_at,updated_at,locked_at,started_at,last_heartbeat_at)
    values(v_task_id,'hocker-one','vertx','vertx','Reserved independent proof (lab only)',v_owner_id,'analysis','working',p_input->>'idempotency_key',
    1,1,false,'draft_only',p_payload,p_input,'{}'::jsonb,'[]'::jsonb,p_input->>'worker_id',v_now,v_now,v_now,v_now,v_now);
  insert into public.agi_runs(id,task_id,project_id,agi_id,status,worker_id,provider,model,attempt,input,output,evidence,created_at,started_at)
    values(v_run_id,v_task_id,'hocker-one','vertx','running',p_input->>'worker_id',p_input->>'provider',p_input->>'model',1,p_input,'{}'::jsonb,'[]'::jsonb,v_now,v_now);
  return jsonb_build_object('status','lab_reserved','task_id',v_task_id,'run_id',v_run_id,
    'observed_at',v_now,'database_single_use_only',true,'identity_verified',false,'publication_authority',false);
end $$;

-- Store only a receipt produced and cryptographically verified by a future
-- TRUSTED isolated verifier. This lab cannot grant that identity. SQL checks
-- exact hash, challenge/subject bindings and guarded persistence, not Ed25519.
create function vertx_lab.consume(p_reviewer_task_id uuid,p_receipt jsonb,p_receipt_sha256 text) returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
declare actual jsonb;
declare j vertx_lab.consumption%rowtype;
declare t public.agi_tasks%rowtype;
declare r public.agi_runs%rowtype;
declare i jsonb;
declare c jsonb;
declare tr jsonb;
declare v_now timestamptz;
declare ev jsonb;
begin
  actual:=vertx_lab.lock_subject();
  select * into strict j from vertx_lab.consumption x where x.task_id=p_reviewer_task_id for update;
  select * into strict t from public.agi_tasks x where x.id=j.task_id for update;
  select * into strict r from public.agi_runs x where x.id=j.run_id for update;
  if j.consumed_at is not null or j.receipt_sha256 is not null then raise exception 'VERTX_CONSUMED'; end if;
  if actual is distinct from j.expected_snapshot then raise exception 'VERTX_SNAPSHOT_CHANGED'; end if;
  i:=j.reservation_input; c:=i->'challenge'; tr:=p_receipt#>'{envelope,transcript}';
  if (t.project_id='hocker-one' and t.agi_id='vertx' and t.assigned_to='vertx' and t.task_type='analysis' and t.status='working'
    and t.created_by=(i->>'owner_id')::uuid and t.idempotency_key=i->>'idempotency_key'
    and t.attempt_count=1 and t.max_attempts=1 and not t.requires_approval and t.write_policy='draft_only'
    and t.payload=j.reservation_payload and t.input=i and t.lock_owner=i->>'worker_id'
    and t.completed_at is null and t.error is null and t.result_hash is null and t.output='{}'::jsonb and t.evidence='[]'::jsonb
    and r.task_id=t.id and r.project_id='hocker-one' and r.agi_id='vertx' and r.status='running'
    and r.worker_id=i->>'worker_id' and r.provider=i->>'provider' and r.model=i->>'model'
    and r.attempt=1 and r.input=i and r.finished_at is null and r.error is null and r.result_hash is null and r.output='{}'::jsonb and r.evidence='[]'::jsonb
    and t.created_at=j.created_at and t.locked_at=j.created_at and t.started_at=j.created_at
    and r.created_at=j.created_at and r.started_at=j.created_at
    and (select count(*) from public.agi_runs x where x.task_id=t.id)=1
    and p_receipt @> '{"kind":"vertx-sre-durable-receipt-v1","transaction_gate":"dedicated_transaction_required","formal_learning_review":false,"owner_decision_required":true,"approved":false,"published":false,"publication_authority":false}'::jsonb
    and (select count(*) from jsonb_object_keys(p_receipt))=10
    and (select count(*) from jsonb_object_keys(p_receipt->'envelope'))=2
    and p_receipt->>'reservation_sha256'=j.reservation_sha256
    and p_receipt->>'transcript_sha256'=vertx_lab.transcript_hash(tr)
    and p_receipt#>>'{envelope,signature}' ~ '^[a-zA-Z0-9_-]{86}$'
    and tr @> '{"version":"vertx-sre-independent-review-proof-v1","algorithm":"Ed25519","project_id":"hocker-one","issuer":"vertx","subject":"vertx","audience":"hocker-one","purpose":"syntia-sre-independent-review","publication_authority":false}'::jsonb
    and tr->>'decision' in('supported_within_scope','needs_changes','rejected')
    and tr->>'challenge_id'=c->>'challenge_id' and tr->>'nonce'=c->>'nonce'
    and tr->>'issued_at'=c->>'issued_at' and tr->>'expires_at'=c->>'expires_at'
    and tr->>'reviewer_task_id'=j.task_id::text and tr->>'reviewer_run_id'=j.run_id::text
    and tr->>'proposal_id'=j.proposal_id::text and tr->>'proposal_digest'=i->>'proposal_digest'
    and tr->>'predecessor_id'=actual#>>'{predecessor,id}'
    and tr->>'predecessor_digest'=actual#>>'{syntia_task,input,predecessor_digest}'
    and tr->>'receipt_hash'=actual#>>'{syntia_task,input,receipt_hash}'
    and tr->>'syntia_task_id'=actual#>>'{syntia_task,id}' and tr->>'syntia_run_id'=actual#>>'{syntia_run,id}'
    and tr->>'result_hash'=actual#>>'{syntia_task,result_hash}'
    and tr->>'input_sha256'=vertx_lab.hash_json(actual#>'{syntia_task,input}')
    and tr->>'source_url'=actual#>>'{proposal,source_url}'
    and (tr->>'source_expires_at')::timestamptz=(actual#>>'{proposal,expires_at}')::timestamptz
    and tr->>'key_fingerprint'=i->>'key_fingerprint' and tr->>'signer_revision'=i->>'signer_revision'
    and vertx_lab.hash_json(tr||'{"decision":null}'::jsonb)=i->>'subject_sha256'
    and p_receipt_sha256=vertx_lab.hash_json(p_receipt)
  ) is not true then raise exception 'VERTX_RECEIPT_OR_ACTIVE_ROWS_INVALID'; end if;
  -- SAME fresh wall-clock value for both terminal writes and private journal.
  -- A delayed lock cannot preserve an old transaction's valid time window.
  v_now:=clock_timestamp();
  if (v_now>=j.created_at and v_now<j.expires_at and v_now<(actual#>>'{proposal,expires_at}')::timestamptz) is not true then
    raise exception 'VERTX_EXPIRED_OR_CLOCK_INVALID'; end if;
  ev:=jsonb_build_array(jsonb_build_object('kind','vertx-durable-receipt-link-v1','task_id',j.task_id,'run_id',j.run_id,
    'reservation_sha256',j.reservation_sha256,'receipt_sha256',p_receipt_sha256));
  update vertx_lab.consumption x set consumed_at=v_now,receipt_sha256=p_receipt_sha256
   where x.task_id=j.task_id and x.consumed_at is null and x.receipt_sha256 is null;
  if not found then raise exception 'VERTX_CONSUMED'; end if;
  update public.agi_tasks x set status='completed',output=p_receipt,evidence=ev,result_hash=p_receipt_sha256,
    completed_at=v_now,updated_at=v_now,last_heartbeat_at=v_now
   where x.id=j.task_id and x.status='working' and x.lock_owner=i->>'worker_id';
  if not found then raise exception 'VERTX_TASK_CONFLICT'; end if;
  update public.agi_runs x set status='completed',output=p_receipt,evidence=ev,result_hash=p_receipt_sha256,finished_at=v_now
   where x.id=j.run_id and x.task_id=j.task_id and x.status='running' and x.worker_id=i->>'worker_id';
  if not found then raise exception 'VERTX_RUN_CONFLICT'; end if;
  return jsonb_build_object('status','lab_consumed','task_id',j.task_id,'run_id',j.run_id,
    'receipt_sha256',p_receipt_sha256,'observed_at',v_now,'database_single_use_only',true,'identity_verified',false,'publication_authority',false);
end $$;

-- No callable privilege granted to any API role or browser. The two DEFINER
-- functions are a dormant transaction mechanism; only lab superuser can test
-- them. The narrowly empowered NOLOGIN owner is distinct from generic RPC
-- owner postgres. No live enrollment, signer, route or identity.
alter function vertx_lab.reserve(jsonb,jsonb,jsonb,text) owner to hocker_vertx_txn_lab;
alter function vertx_lab.consume(uuid,jsonb,text) owner to hocker_vertx_txn_lab;
alter function vertx_lab.lock_subject() owner to hocker_vertx_lock_lab;
revoke create on schema vertx_lab from hocker_vertx_txn_lab, hocker_vertx_lock_lab;
revoke all on all functions in schema vertx_lab from public, anon, authenticated, service_role;
grant execute on function vertx_lab.canonical_json(jsonb),vertx_lab.hash_json(jsonb),vertx_lab.transcript_hash(jsonb),vertx_lab.lock_subject() to hocker_vertx_txn_lab;
grant execute on function vertx_lab.canonical_json(jsonb),vertx_lab.hash_json(jsonb),vertx_lab.reserved_event_alias(text,text,jsonb) to hocker_vertx_lock_lab;
commit;
