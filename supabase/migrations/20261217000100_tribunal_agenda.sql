-- La API pública pasa por la Edge Function. Las tablas no están en el esquema de la API.
create schema agenda;
revoke all on schema agenda from public, anon, authenticated;
grant usage on schema agenda to service_role;
create table agenda.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table agenda.settings (
  singleton boolean primary key default true check(singleton),
  project_ref text not null check (project_ref ~ '^[a-z0-9]{20}$')
);
create table agenda.slots (
  id uuid primary key default gen_random_uuid(),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  published boolean not null default true,
  check (starts_at < ends_at),
  check (extract(isodow from starts_at at time zone 'America/Caracas') between 1 and 5),
  check ((starts_at at time zone 'America/Caracas')::date = (ends_at at time zone 'America/Caracas')::date),
  check ((starts_at at time zone 'America/Caracas')::time >= time '08:00'
    and (ends_at at time zone 'America/Caracas')::time <= time '12:00'),
  exclude using gist (tstzrange(starts_at, ends_at, '[)') with &&) where (published)
);
create table agenda.requests (
  id uuid primary key default gen_random_uuid(),
  request_key uuid not null unique,
  slot_id uuid not null references agenda.slots,
  code text unique not null default upper(left(replace(gen_random_uuid()::text, '-', ''),10)),
  name text not null check (char_length(name) between 2 and 100),
  phone text not null check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  consent boolean not null,
  status text not null default 'pending' check(status in ('pending','confirmed','rejected','cancelled')),
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz
);
create unique index one_request_per_slot on agenda.requests(slot_id)
  where status in ('pending','confirmed');
create index request_history on agenda.requests(slot_id, created_at);
create index request_rate on agenda.requests(phone, created_at);
create table agenda.notices (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references agenda.requests on delete cascade,
  kind text not null check(kind in ('pending','confirmed','reminder','rejected','cancelled')),
  state text not null default 'queued' check(state in ('queued','sending','sent','failed','skipped','simulated')),
  due_at timestamptz not null,
  attempts integer not null default 0,
  claimed_at timestamptz,
  provider_id text,
  unique(request_id, kind)
);
create index due_notices on agenda.notices(due_at) where state = 'queued';
create index active_sends on agenda.notices(claimed_at) where state = 'sending';
alter table agenda.settings enable row level security;
alter table agenda.slots enable row level security;
alter table agenda.requests enable row level security;
alter table agenda.notices enable row level security;
alter table agenda.admins enable row level security;
revoke all on all tables in schema agenda from public, anon, authenticated;
grant select on agenda.settings to service_role;
grant select,insert,update on agenda.slots,agenda.requests,agenda.notices to service_role;

-- Solo esta comprobación privada requiere acceso a las sesiones de Auth.
create function agenda.admin_session(actor uuid, session_key uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select from agenda.admins a join auth.sessions s on s.user_id=a.user_id
    where a.user_id=actor and s.id=session_key
  )
$$;
revoke all on function agenda.admin_session(uuid,uuid) from public, anon, authenticated;
grant execute on function agenda.admin_session(uuid,uuid) to service_role;

create function agenda.slot_json(s agenda.slots)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id',s.id,
    'date',to_char(s.starts_at at time zone 'America/Caracas','YYYY-MM-DD'),
    'start',to_char(s.starts_at at time zone 'America/Caracas','HH24:MI'),
    'end',to_char(s.ends_at at time zone 'America/Caracas','HH24:MI'))
$$;

-- El usuario y la sesión provienen del token verificado por Auth.
create function public.tribunal_agenda(op text, data jsonb, actor uuid, session_key uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  s agenda.slots;
  r agenda.requests;
  result jsonb;
  local_day date := (now() at time zone 'America/Caracas')::date;
  next_status text;
  requested_day date;
  reminder_at timestamptz;
  notice_id uuid;
  scheduled boolean := exists(select from agenda.settings);
begin
  if op = 'available' then
    select coalesce(jsonb_agg(agenda.slot_json(t) order by t.starts_at), '[]'::jsonb)
      into result from agenda.slots t
      where t.starts_at > now() and t.published
      and not exists(select 1 from agenda.requests a where a.slot_id=t.id and a.status in ('pending','confirmed'));
    return jsonb_build_object('slots',result,'scheduled',scheduled);
  end if;

  if op = 'book' then
    if not scheduled then data := data || '{"consent":false}'::jsonb; end if;
    -- Serializar la reserva con la retirada del turno y los reintentos del teléfono.
    perform pg_advisory_xact_lock(hashtextextended(data->>'phone', 0));
    select * into s from agenda.slots where id=(data->>'slotId')::uuid for update;
    if not found then return '{"error":"taken"}'; end if;
    select * into r from agenda.requests where request_key=(data->>'requestId')::uuid;
    if found then
      if r.slot_id<>s.id or r.name<>data->>'name' or r.phone<>data->>'phone'
        or r.consent<>(data->>'consent')::boolean or r.status in ('rejected','cancelled')
        then return '{"error":"taken"}'; end if;
    else
      if not s.published or s.starts_at<=now() or exists(
        select from agenda.requests where slot_id=s.id and status in ('pending','confirmed')
      ) then return '{"error":"taken"}'; end if;
      if (select count(*) from agenda.requests where phone=data->>'phone'
        and created_at > now()-interval '1 hour') >= 3 then return '{"error":"rate"}'; end if;
      insert into agenda.requests(request_key,slot_id,name,phone,consent)
        values ((data->>'requestId')::uuid,s.id,data->>'name',data->>'phone',(data->>'consent')::boolean)
        returning * into r;
      if r.consent then
        insert into agenda.notices(request_id,kind,due_at) values(r.id,'pending',now()) returning id into notice_id;
      end if;
    end if;
    return jsonb_build_object('slot',agenda.slot_json(s),'status',r.status,'code',r.code,
      'outgoing',notice_id,'scheduled',scheduled);
  end if;

  if not agenda.admin_session(actor,session_key) then
    return '{"error":"forbidden"}';
  end if;
  if op = 'authorized' then return '{"allowed":true}'; end if;
  if op = 'schedule' then
    select coalesce(jsonb_agg(item order by ts, priority),'[]'::jsonb) into result from (
      select t.starts_at as ts, 0 as priority, agenda.slot_json(t) ||
        jsonb_build_object('status','available','request',null) as item
      from agenda.slots t where t.published and t.starts_at > now()
      and not exists(select from agenda.requests a where a.slot_id=t.id and a.status in ('pending','confirmed'))
      union all
      select t.starts_at, 1, agenda.slot_json(t) || jsonb_build_object('status',a.status,
        'request', jsonb_build_object('id',a.id,'code',a.code,'name',a.name,'phone',a.phone,
        'consent',a.consent,'notifications',coalesce((
          select jsonb_agg(jsonb_build_object('kind',n.kind,'state',n.state,
            'dueAt',floor(extract(epoch from n.due_at)*1000)) order by n.due_at)
          from agenda.notices n where n.request_id=a.id), '[]'::jsonb)))
      from agenda.slots t join agenda.requests a on a.slot_id=t.id
      where (t.starts_at at time zone 'America/Caracas')::date >= local_day-30
    ) history;
    return jsonb_build_object('today',local_day,'slots',result,'scheduled',scheduled);
  elsif op = 'create' then
    requested_day := (data->>'date')::date;
    insert into agenda.slots(starts_at,ends_at) values
      ((requested_day+(data->>'start')::time) at time zone 'America/Caracas',
       (requested_day+(data->>'end')::time) at time zone 'America/Caracas') returning * into s;
    if s.starts_at <= now() then raise check_violation; end if;
    return agenda.slot_json(s);
  elsif op = 'remove' then
    select * into s from agenda.slots where id=(data->>'id')::uuid and published for update;
    if not found or exists(select from agenda.requests where slot_id=s.id and status in ('pending','confirmed'))
      then return '{"error":"taken"}'; end if;
    update agenda.slots set published=false where id=s.id;
    return '{"removed":true}';
  elsif op in ('confirm','cancel','reject') then
    select * into r from agenda.requests where id=(data->>'id')::uuid for update;
    if not found or (op='cancel' and r.status<>'confirmed')
      or (op<>'cancel' and r.status<>'pending') then return '{"error":"stale"}'; end if;
    select * into s from agenda.slots where id=r.slot_id;
    if s.starts_at<=now() then return '{"error":"past"}'; end if;
    next_status := case op when 'cancel' then 'cancelled' when 'reject' then 'rejected' else 'confirmed' end;
    update agenda.requests set status=next_status,decided_at=now(),decided_by=actor where id=r.id;
    update agenda.notices set state='skipped' where request_id=r.id and state='queued';
    if r.consent then
      insert into agenda.notices(request_id,kind,due_at) values(r.id,next_status,now()) returning id into notice_id;
      if next_status='confirmed' then
        reminder_at := s.starts_at - interval '24 hours';
        insert into agenda.notices(request_id,kind,due_at,state)
          values(r.id,'reminder',reminder_at,case when reminder_at > now() then 'queued' else 'skipped' end);
      end if;
    end if;
    return jsonb_build_object('status',next_status,'outgoing',notice_id);
  end if;
  return '{"error":"invalid"}';
exception
  when exclusion_violation then return '{"error":"overlap"}';
  when unique_violation then return '{"error":"taken"}';
  when check_violation or not_null_violation or data_exception then return '{"error":"invalid"}';
end $$;

revoke all on function public.tribunal_agenda(text,jsonb,uuid,uuid) from public, anon, authenticated;
grant execute on function public.tribunal_agenda(text,jsonb,uuid,uuid) to service_role;

-- Cada ejecución programada recibe un identificador de un solo uso, válido dos minutos.
create table agenda.tickets (
  id uuid primary key default gen_random_uuid(),
  expiry timestamptz not null default (now()+interval '2 minutes')
);
alter table agenda.tickets enable row level security;
revoke all on agenda.tickets from public, anon, authenticated;
grant select,delete on agenda.tickets to service_role;

create function public.tribunal_claim(ticket uuid, immediate_id uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  batch jsonb;
begin
  if immediate_id is null then
    delete from agenda.tickets where id=ticket and expiry>=now();
    if not found then return '{"error":"forbidden"}'; end if;
  end if;
  -- Un envío interrumpido con resultado desconocido requiere revisión, no duplicarlo.
  update agenda.notices set state='failed' where state='sending' and claimed_at<now()-interval '5 minutes';
  update agenda.notices n set state='skipped'
    from agenda.requests a join agenda.slots s on s.id=a.slot_id
    where n.request_id=a.id and n.state='queued' and (
      not a.consent or s.starts_at<=now() or
      (n.kind='reminder' and (a.status<>'confirmed' or
        (now() at time zone 'America/Caracas')::date >= (s.starts_at at time zone 'America/Caracas')::date))
      or (n.kind<>'reminder' and n.kind<>a.status));
  with due as (
    select n.id from agenda.notices n
    where (immediate_id is null or immediate_id=n.id) and n.state='queued' and n.due_at<=now()
      and not exists(select from agenda.notices older where older.request_id=n.request_id and
        (older.state='sending' or (n.kind='reminder' and older.kind='confirmed' and older.state='queued')))
    order by n.due_at limit 10 for update skip locked
  ), taken as (
    update agenda.notices n set claimed_at=now(), state='sending', attempts=attempts+1
      from due where n.id=due.id returning n.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'kind',t.kind,
    'phone',a.phone,'slot',agenda.slot_json(s))), '[]'::jsonb) into batch
    from taken t join agenda.requests a on t.request_id=a.id join agenda.slots s on s.id=a.slot_id;
  return jsonb_build_object('jobs',batch);
end $$;

create function public.tribunal_finish(notice_id uuid, outcome text, provider text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  if outcome not in ('sent','failed','simulated','retry','skipped') then raise invalid_parameter_value; end if;
  update agenda.notices n set
    state=case when outcome<>'retry' then outcome when attempts>=4 then 'failed' else 'queued' end,
    due_at=case when outcome='retry' then now()+(interval '1 minute' * (2^attempts)) else due_at end,
    provider_id=left(provider,255)
    where n.id=notice_id and n.state='sending';
  return jsonb_build_object('updated',found);
end $$;

revoke all on function public.tribunal_claim(uuid,uuid) from public, anon, authenticated;
revoke all on function public.tribunal_finish(uuid,text,text) from public, anon, authenticated;
grant execute on function public.tribunal_claim(uuid,uuid) to service_role;
grant execute on function public.tribunal_finish(uuid,text,text) to service_role;
