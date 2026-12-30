-- La ficha es interna. No forma parte de las respuestas de Agenda, del
-- expediente que recibe el asesor ni del índice de búsqueda de documentos.
create table causas.fumus (
  request_id uuid primary key references agenda.requests(id),
  case_id uuid unique references causas.cases(id),
  revision integer not null check (revision>0),
  fields jsonb not null check (jsonb_typeof(fields)='object')
);

-- Registrar quién guardó, abrió una causa o solicitó una impresión. No
-- duplicar los datos personales ni las observaciones en el historial.
create table causas.fumus_events (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references causas.fumus(request_id),
  actor_id uuid not null references causas.profiles(id),
  action text not null check (action in ('save','open','print')),
  revision integer not null check (revision>0),
  recorded_at timestamptz not null default clock_timestamp()
);
create index fumus_events_request on causas.fumus_events(request_id,recorded_at desc);
create index fumus_events_actor on causas.fumus_events(actor_id);

alter table causas.fumus enable row level security;
alter table causas.fumus_events enable row level security;
revoke all on causas.fumus,causas.fumus_events from public,anon,authenticated,service_role;
grant select,insert,update(fields,case_id,revision) on causas.fumus to service_role;
grant insert on causas.fumus_events to service_role;

-- Una única proyección para el listado y el encabezado de la ficha.
create function causas.fumus_item(r agenda.requests,s agenda.slots,f causas.fumus,c causas.cases)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id',r.id,'code',r.code,'name',coalesce(f.fields->>'name',r.name),
    'date',to_char(s.starts_at at time zone 'America/Caracas','YYYY-MM-DD'),
    'start',to_char(s.starts_at at time zone 'America/Caracas','HH24:MI'),
    'status',r.status,'revision',coalesce(f.revision,0),'caseId',f.case_id,'protocol',c.protocol)
$$;
revoke all on function causas.fumus_item(agenda.requests,agenda.slots,causas.fumus,causas.cases)
  from public,anon,authenticated;
grant execute on function causas.fumus_item(agenda.requests,agenda.slots,causas.fumus,causas.cases)
  to service_role;

create function public.tribunal_fumus(op text,data jsonb,actor uuid,session_key uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  staff causas.profiles;
  appointment agenda.requests;
  slot agenda.slots;
  sheet causas.fumus;
  linked causas.cases;
  target uuid;
  result jsonb;
  needle text;
  skip_count integer;
  today timestamptz := date_trunc('day',now(),'America/Caracas');
  visit date;
  form jsonb;
  hints jsonb;
  born date;
  married text;
  limits constant jsonb := '{
    "referredBy":140,"name":100,"birthDate":10,"identity":30,"profession":100,
    "phone":24,"email":254,"address":350,"spouse":150,"parish":150,"diocese":150,
    "marriageDate":10,"children":2,"civil":2,"notes":1000
  }';
begin
  select * into staff from causas.profiles p where p.user_id=actor and p.active for share;
  if not found or staff.role not in ('coordinador','notaria')
    or not causas.session_valid(actor,session_key,staff.email,staff.valid_after)
    then return '{"error":"forbidden"}'; end if;
  if jsonb_typeof(data) is distinct from 'object' then return '{"error":"invalid"}'; end if;

  if op='advisors' then
    if data<>'{}'::jsonb then return '{"error":"invalid"}'; end if;
    select jsonb_build_object('advisors',coalesce(
      jsonb_agg(jsonb_build_object('id',p.id,'name',p.name) order by p.name,p.id),'[]'::jsonb))
    into result from causas.profiles p where p.role='asesor' and p.active;
    return result;
  end if;

  -- Mostrar el acceso desde una causa sin leer los campos de su ficha.
  if op='linked' then
    if data-'caseId'<>'{}'::jsonb or jsonb_typeof(data->'caseId') is distinct from 'string'
      then return '{"error":"invalid"}'; end if;
    return jsonb_build_object('linked',exists(
      select from causas.fumus f where f.case_id=(data->>'caseId')::uuid
    ));
  end if;

  if op='list' then
    if data-array['query','offset']<>'{}'::jsonb
      or jsonb_typeof(data->'query') is distinct from 'string'
      or length(data->>'query')>100 or (data->>'query') ~ '[[:cntrl:]<>]'
      or jsonb_typeof(data->'offset') is distinct from 'number'
      or (data->>'offset') !~ '^[0-9]+$' or (data->>'offset')::integer>1000000
      then return '{"error":"invalid"}'; end if;
    skip_count := (data->>'offset')::integer;
    needle := btrim(causas.search_fold(data->>'query'));
    -- El usuario aporta texto literal, nunca un patrón especial de SQL.
    -- Buscar también por el nombre original si se corrigió en la entrevista.
    with matches as (
      select r.id,s.starts_at from agenda.requests r
      join agenda.slots s on s.id=r.slot_id
      left join causas.fumus f on f.request_id=r.id
      left join causas.cases c on c.id=f.case_id
      where (r.status='confirmed' or (r.status='cancelled' and f.request_id is not null))
        and (btrim(data->>'query')='' or (needle<>'' and (
          strpos(causas.search_fold(r.code),needle)>0 or strpos(causas.search_fold(r.name),needle)>0
          or strpos(causas.search_fold(f.fields->>'name'),needle)>0
          or strpos(causas.search_fold(c.protocol),needle)>0)))
    ), batch as (
      select id,row_number() over (
        order by (starts_at<today),case when starts_at>=today then starts_at end,starts_at desc,id
      ) as position from matches order by position limit 25 offset skip_count
    )
    select jsonb_build_object('total',(select count(*) from matches),
      'items',coalesce(jsonb_agg(causas.fumus_item(r,s,f,c) order by b.position),'[]'::jsonb))
    into result from batch b
    join agenda.requests r on r.id=b.id
    join agenda.slots s on s.id=r.slot_id
    left join causas.fumus f on f.request_id=r.id
    left join causas.cases c on c.id=f.case_id;
    return result;
  end if;

  if op is null or op not in ('detail','save','open','print') then return '{"error":"invalid"}'; end if;
  if op='detail' and data ? 'caseId' then
    if data-'caseId'<>'{}'::jsonb then return '{"error":"invalid"}'; end if;
    select f.request_id into target from causas.fumus f where f.case_id=(data->>'caseId')::uuid;
  else
    target := (data->>'id')::uuid;
    if op='detail' and data-'id'<>'{}'::jsonb then return '{"error":"invalid"}'; end if;
  end if;

  -- La solicitud existe incluso antes de la primera ficha. Bloquearla
  -- serializa las altas simultáneas y las cancelaciones desde Agenda.
  if op in ('save','open') then
    select * into appointment from agenda.requests r where r.id=target for update;
  else
    select * into appointment from agenda.requests r where r.id=target for share;
  end if;
  if not found or appointment.status not in ('confirmed','cancelled') then return '{"error":"missing"}'; end if;
  select * into sheet from causas.fumus f where f.request_id=target;
  if appointment.status='cancelled' then
    if not found then return '{"error":"missing"}'; end if;
    if op in ('save','open') then return '{"error":"stale"}'; end if;
  end if;
  select * into strict slot from agenda.slots s where s.id=appointment.slot_id;
  visit := (slot.starts_at at time zone 'America/Caracas')::date;
  if op<>'detail' then
    if jsonb_typeof(data->'revision') is distinct from 'number' or (data->>'revision') !~ '^[0-9]+$'
      then return '{"error":"invalid"}'; end if;
    if coalesce(sheet.revision,0)<>(data->>'revision')::integer
      or (op in ('open','print') and sheet.request_id is null)
      then return '{"error":"stale"}'; end if;
  end if;

  if op='save' then
    form := data->'fields';
    if data-array['id','revision','fields']<>'{}'::jsonb or jsonb_typeof(form) is distinct from 'object'
      then return '{"error":"invalid"}'; end if;
    if jsonb_typeof(form->'approximate') is distinct from 'boolean'
      or (form-'approximate'-array(select jsonb_object_keys(limits)))<>'{}'::jsonb
      or exists (
        select from jsonb_each_text(limits) k where jsonb_typeof(form->k.key) is distinct from 'string'
          or length(form->>k.key)>k.value::integer
          or (case when k.key in ('notes','address') then translate(form->>k.key,E'\r\n','')
                   else form->>k.key end) ~ '[[:cntrl:]<>]'
      ) then return '{"error":"invalid"}'; end if;
    if length(btrim(form->>'name'))<2 or (form->>'phone') !~ '^[+]?[0-9 ()-]+$'
      or length(regexp_replace(form->>'phone','[^0-9]','','g'))<7
      or (form->>'email'<>'' and (form->>'email') !~ '^[^[:space:]@]+@[^[:space:]@.]+([.][^[:space:]@.]+)+$')
      or form->>'civil' not in ('','si','no')
      or (form->>'children') !~ '^[0-9]{0,2}$'
      then return '{"error":"invalid"}'; end if;
    if form->>'birthDate'<>'' then
      if (form->>'birthDate') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return '{"error":"invalid"}'; end if;
      born := (form->>'birthDate')::date;
      if born<date '1900-01-01' or born>visit then return '{"error":"invalid"}'; end if;
    end if;
    married := form->>'marriageDate';
    if married ~ '^[0-9]{4}$' then
      if form->>'approximate'<>'true' or married::integer<1900 or married::integer>extract(year from visit)
        or married::integer<extract(year from born) then return '{"error":"invalid"}'; end if;
    elsif married<>'' then
      if married !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or married::date<date '1900-01-01'
        or married::date>visit or married::date<born then return '{"error":"invalid"}'; end if;
    end if;

    if sheet.request_id is null then
      insert into causas.fumus(request_id,revision,fields) values(target,1,form) returning * into sheet;
    else
      update causas.fumus set fields=form,revision=revision+1 where request_id=target returning * into sheet;
    end if;
  elsif op='open' then
    if sheet.case_id is not null then return '{"error":"stale"}'; end if;
    if slot.starts_at>now() then return '{"error":"early"}'; end if;
    if data-array['id','revision','protocol','title','year','advisorId']<>'{}'::jsonb
      or jsonb_typeof(data->'protocol') is distinct from 'string'
      or jsonb_typeof(data->'title') is distinct from 'string'
      or jsonb_typeof(data->'year') is distinct from 'number'
      or not (data ? 'advisorId') or jsonb_typeof(data->'advisorId') not in ('string','null')
      or (data->>'protocol') ~ '[[:cntrl:]<>]' or (data->>'title') ~ '[[:cntrl:]<>]'
      then return '{"error":"invalid"}'; end if;
    -- La apertura requiere una decisión explícita. Reutiliza las validaciones
    -- del alta de causas y su asiento de historial, en la misma transacción.
    result := public.tribunal_causas('create',(data-array['id','revision'])||'{"stage":"recibida"}',
      actor,session_key);
    if result->>'ok' is distinct from 'true' then return result; end if;
    select * into strict linked from causas.cases c where c.protocol=upper(btrim(data->>'protocol'));
    update causas.fumus set case_id=linked.id,revision=revision+1 where request_id=target returning * into sheet;
  elsif op='print' and data-array['id','revision']<>'{}'::jsonb then
    return '{"error":"invalid"}';
  end if;

  if op in ('save','open','print') then
    insert into causas.fumus_events(request_id,actor_id,action,revision)
      values(target,staff.id,op,sheet.revision);
  end if;
  if sheet.case_id is not null and linked.id is null then
    select * into strict linked from causas.cases c where c.id=sheet.case_id;
  end if;
  hints := jsonb_strip_nulls(jsonb_build_object(
    'year',appointment.interview->>'year','place',appointment.interview->>'place',
    'marriage',appointment.interview->>'marriage','civil',appointment.interview->>'civil',
    'topic',appointment.interview->>'topic'));
  form := coalesce(sheet.fields,jsonb_build_object(
    'referredBy','','name',appointment.name,'birthDate','','identity','','profession','',
    'phone',appointment.phone,'email',coalesce(appointment.interview->>'email',''),'address','',
    'spouse','','parish','',
    'diocese',case when hints->>'place'='maracaibo' then 'Arquidiócesis de Maracaibo' else '' end,
    'marriageDate',coalesce(hints->>'year',''),'approximate',coalesce(hints->>'year','')<>'',
    'children','','civil',case when hints->>'civil'='divorcio' then 'si'
      when hints->>'civil' in ('separacion','tramite') then 'no' else '' end,'notes',''
  ));
  return jsonb_build_object('item',causas.fumus_item(appointment,slot,sheet,linked),'fields',form,'hints',hints);
exception
  when unique_violation then return '{"error":"duplicate"}';
  when data_exception or check_violation or not_null_violation or foreign_key_violation then
    return '{"error":"invalid"}';
end $$;
revoke all on function public.tribunal_fumus(text,jsonb,uuid,uuid) from public,anon,authenticated;
grant execute on function public.tribunal_fumus(text,jsonb,uuid,uuid) to service_role;

-- Notaría lleva la Agenda con la misma cuenta personal de Causas.
-- Conservar la lista de operadores originales, pero no permitir que un
-- registro anterior eluda una suspensión o un cambio al rol de asesor.
-- La función privada existente requiere consultar auth.sessions.
create or replace function agenda.admin_session(actor uuid, session_key uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select from auth.sessions s
    left join causas.profiles p on p.user_id=s.user_id
    where s.user_id=actor and s.id=session_key
      and (
        (p.role='notaria' and p.active and causas.session_valid(actor,session_key,p.email,p.valid_after))
        or (exists (select from agenda.admins a where a.user_id=actor)
            and (p.id is null or (p.role='coordinador' and p.active and
              causas.session_valid(actor,session_key,p.email,p.valid_after))))
      )
  )
$$;
revoke all on function agenda.admin_session(uuid,uuid) from public,anon,authenticated;
grant execute on function agenda.admin_session(uuid,uuid) to service_role;
