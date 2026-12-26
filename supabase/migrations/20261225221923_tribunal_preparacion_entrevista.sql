-- Información opcional para preparar la entrevista. Forma parte de la misma
-- reserva, con los mismos permisos y sin adjuntos ni narraciones de la causa.
alter table agenda.requests add column interview jsonb not null default '{}'::jsonb
  constraint interview_fields check (
    jsonb_typeof(interview) = 'object'
    and (interview - array['email','callback','topic','marriage','place','year','civil']) = '{}'::jsonb
    and pg_column_size(interview) <= 1500
  );

-- Mantener la firma, las autorizaciones y el recibo público originales. Solo
-- la vista de agenda autorizada incluye las respuestas de la entrevista.
create or replace function public.tribunal_agenda(op text, data jsonb, actor uuid, session_key uuid)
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
  answers jsonb := coalesce(data->'interview', '{}'::jsonb);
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
        or r.consent<>(data->>'consent')::boolean or r.interview<>answers
        or r.status in ('rejected','cancelled')
        then return '{"error":"taken"}'; end if;
    else
      if not s.published or s.starts_at<=now() or exists(
        select from agenda.requests where slot_id=s.id and status in ('pending','confirmed')
      ) then return '{"error":"taken"}'; end if;
      if (select count(*) from agenda.requests where phone=data->>'phone'
        and created_at > now()-interval '1 hour') >= 3 then return '{"error":"rate"}'; end if;
      insert into agenda.requests(request_key,slot_id,name,phone,consent,interview)
        values ((data->>'requestId')::uuid,s.id,data->>'name',data->>'phone',(data->>'consent')::boolean,answers)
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
        'interview',a.interview,'consent',a.consent,'notifications',coalesce((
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
