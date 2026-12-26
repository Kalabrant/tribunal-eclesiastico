-- El registro del personal de causas es independiente de los permisos de Agenda.
create schema causas;
revoke all on schema causas from public, anon, authenticated;
grant usage on schema causas to service_role;

create table causas.profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users(id) on delete restrict,
  name text not null check (length(btrim(name)) between 2 and 100),
  email text unique not null check (email=lower(btrim(email)) and length(email) between 5 and 254),
  role text not null check (role in ('coordinador','notaria','asesor')),
  active boolean not null default true,
  valid_after timestamptz not null default '-infinity',
  activation_hash text unique,
  activation_until timestamptz,
  claim_id uuid,
  claim_until timestamptz,
  created_at timestamptz not null default now(),
  check (role <> 'coordinador' or user_id is not null),
  check (user_id is null or (activation_hash is null and claim_id is null))
);
create table causas.cases (
  id uuid primary key default gen_random_uuid(),
  protocol text unique not null check (length(protocol) between 2 and 40 and protocol=upper(btrim(protocol))),
  title text not null check (length(btrim(title)) between 2 and 150),
  year integer not null check (year between 1900 and 9999),
  stage text not null check (stage in ('recibida','citaciones','instruccion','peritaje','estudio','firmada','notificacion','archivada')),
  advisor_id uuid references causas.profiles(id),
  revision integer not null default 1,
  created_at timestamptz not null default now()
);
create index cases_by_advisor on causas.cases(advisor_id);
create table causas.history (
  case_id uuid not null references causas.cases(id),
  revision integer not null,
  actor_id uuid not null references causas.profiles(id),
  from_id uuid references causas.profiles(id),
  to_id uuid references causas.profiles(id),
  stage text not null,
  reason text not null check(length(btrim(reason)) between 3 and 200),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (case_id,revision)
);
create table causas.access_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references causas.profiles(id),
  target_id uuid not null references causas.profiles(id),
  event text not null,
  recorded_at timestamptz not null default clock_timestamp()
);
create index history_actor on causas.history(actor_id);
create index history_from on causas.history(from_id);
create index history_to on causas.history(to_id);
create index access_actor on causas.access_log(actor_id);
create index access_target on causas.access_log(target_id);
alter table causas.profiles enable row level security;
alter table causas.cases enable row level security;
alter table causas.history enable row level security;
alter table causas.access_log enable row level security;
revoke all on all tables in schema causas from public, anon, authenticated, service_role;
grant select,insert,update on causas.profiles,causas.cases to service_role;
grant select,insert on causas.history to service_role;
grant insert on causas.access_log to service_role;

-- Dos comprobaciones privadas de solo lectura. Ninguna consulta de Auth se expone
-- directamente por la API ni confía en metadatos de perfil editables.
create function causas.session_valid(uid uuid, sid uuid, mail text, cutoff timestamptz)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select from auth.sessions s join auth.users u on u.id=s.user_id
    where s.id=sid and s.user_id=uid and s.created_at >= cutoff
      and u.email_confirmed_at is not null and lower(u.email)=mail
  )
$$;
create function causas.confirmed(uid uuid, mail text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from auth.users u where u.id=uid
    and u.email_confirmed_at is not null and lower(u.email)=mail)
$$;
create function causas.case_json(c causas.cases)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('id',c.id,'protocol',c.protocol,'title',c.title,
    'year',c.year,'stage',c.stage,'advisorId',c.advisor_id,'revision',c.revision)
$$;
revoke all on all functions in schema causas from public, anon, authenticated;
grant execute on all functions in schema causas to service_role;

create function public.tribunal_causas(op text,data jsonb,actor uuid,session_key uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  staff causas.profiles;
  target causas.profiles;
  c causas.cases;
  previous uuid;
  destination uuid;
  reason_text text;
  visible_cases jsonb;
  team jsonb := '[]'::jsonb;
  changes jsonb := '[]'::jsonb;
  manager boolean;
  access_event text;
begin
  -- Solo la función de servidor puede consumir el código y vincular el UUID
  -- que acaba de devolver Auth. El código nunca se almacena en claro.
  if op = 'claim' then
    update causas.profiles set activation_hash=null, activation_until=null,
      claim_id=(data->>'ticket')::uuid, claim_until=clock_timestamp()+interval '2 minutes'
    where email=data->>'email' and activation_hash=data->>'digest' and activation_until>now()
      and user_id is null and active and role in ('asesor','notaria')
    returning * into target;
    if not found then return '{"error":"activation"}'; end if;
    return jsonb_build_object('id',target.id);
  end if;
  if op='bind' then
    update causas.profiles set user_id=(data->>'uid')::uuid,claim_id=null,claim_until=null,
      valid_after=clock_timestamp()
    where id=(data->>'id')::uuid and claim_id=(data->>'ticket')::uuid and claim_until>now()
      and active and user_id is null and causas.confirmed((data->>'uid')::uuid,email)
    returning * into target;
    if not found then return '{"error":"activation"}'; end if;
    insert into causas.access_log(actor_id,target_id,event) values (target.id,target.id,'activated');
    return '{"ok":true}';
  end if;
  if op='release' then
    update causas.profiles set claim_id=null,claim_until=null where id=(data->>'id')::uuid
      and claim_id=(data->>'ticket')::uuid and user_id is null;
    return '{"ok":true}';
  end if;

  select * into staff from causas.profiles where user_id=actor and active for share;
  if not found or not causas.session_valid(actor,session_key,staff.email,staff.valid_after) then
    return '{"error":"forbidden"}';
  end if;
  manager := staff.role in ('coordinador','notaria');
  if op='me' then
    return jsonb_build_object('profile',jsonb_build_object('id',staff.id,'name',staff.name,'role',staff.role));
  end if;
  if op='list' then
    select coalesce(jsonb_agg(causas.case_json(t) order by t.year desc, t.protocol),'[]'::jsonb)
      into visible_cases from causas.cases t where manager or t.advisor_id=staff.id;
    if manager then
      select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'role',p.role,
        'active',p.active,'activated',p.user_id is not null) ||
        case when staff.role='coordinador' then jsonb_build_object('email',p.email) else '{}'::jsonb end
        order by p.name),'[]'::jsonb) into team
      from causas.profiles p where p.role='asesor' or (p.role='notaria' and staff.role='coordinador');
    end if;
    return jsonb_build_object('cases',visible_cases,'advisors',team);
  end if;
  if op='detail' then
    select * into c from causas.cases t where t.id=(data->>'id')::uuid and (manager or t.advisor_id=staff.id);
    if not found then return '{"error":"missing"}'; end if;
    if manager then
      select coalesce(jsonb_agg(jsonb_build_object('at',h.recorded_at,'fromName',a.name,
        'toName',b.name,'actorName',p.name,'reason',h.reason,'stage',h.stage)
        order by h.revision desc),'[]'::jsonb) into changes
      from causas.history h join causas.profiles p on p.id=h.actor_id
      left join causas.profiles a on a.id=h.from_id left join causas.profiles b on b.id=h.to_id
      where h.case_id=c.id;
    end if;
    return jsonb_build_object('case',causas.case_json(c),'history',changes);
  end if;
  if not manager then return '{"error":"forbidden"}'; end if;

  if op in ('create','assign','stage') then
    if op in ('create','assign') then
      destination := (data->>'advisorId')::uuid;
      if destination is not null then
        perform 1 from causas.profiles where id=destination and active and role='asesor' for share;
        if not found then return '{"error":"invalid"}'; end if;
      end if;
    end if;
    if op='create' then
      if (data->>'year')::int > extract(year from now() at time zone 'America/Caracas') then
        return '{"error":"invalid"}';
      end if;
      insert into causas.cases(protocol,title,year,stage,advisor_id)
        values (upper(btrim(data->>'protocol')),btrim(data->>'title'),(data->>'year')::int,data->>'stage',destination)
        returning * into c;
      reason_text := 'Registro inicial de la causa';
    else
      select * into c from causas.cases where id=(data->>'id')::uuid for update;
      if not found then return '{"error":"missing"}'; end if;
      if c.revision is distinct from (data->>'revision')::int then return '{"error":"stale"}'; end if;
      previous := c.advisor_id;
      reason_text := btrim(data->>'reason');
      if op='assign' then
        if previous is not distinct from destination then return '{"error":"invalid"}'; end if;
        update causas.cases set advisor_id=destination,revision=revision+1 where id=c.id returning * into c;
      else
        if c.stage=data->>'stage' then return '{"error":"invalid"}'; end if;
        update causas.cases set stage=data->>'stage',revision=revision+1 where id=c.id returning * into c;
      end if;
    end if;
    insert into causas.history(case_id,revision,actor_id,from_id,to_id,stage,reason)
      values (c.id,c.revision,staff.id,previous,c.advisor_id,c.stage,reason_text);
    return '{"ok":true}';
  end if;
  if staff.role<>'coordinador' then return '{"error":"forbidden"}'; end if;
  if op='add_advisor' then
    insert into causas.profiles(name,email,role) values (btrim(data->>'name'),lower(btrim(data->>'email')),'asesor')
      returning * into target;
    access_event := 'registered';
  elsif op in ('access','issue') then
    select * into target from causas.profiles where id=(data->>'id')::uuid and role in ('asesor','notaria') for update;
    if not found then return '{"error":"missing"}'; end if;
    if target.claim_until > clock_timestamp() then return '{"error":"stale"}'; end if;
    if op='access' then
      update causas.profiles set active=(data->>'active')::boolean,valid_after=clock_timestamp(),
        activation_hash=null,activation_until=null,claim_id=null,claim_until=null where id=target.id;
      access_event := case when (data->>'active')::boolean then 'enabled' else 'suspended' end;
    else
      if not target.active or target.user_id is not null or length(data->>'digest') is distinct from 64 then
        return '{"error":"invalid"}';
      end if;
      update causas.profiles set activation_hash=data->>'digest',activation_until=clock_timestamp()+interval '24 hours',
        claim_id=null,claim_until=null where id=target.id;
      access_event := 'issued';
    end if;
  else
    return '{"error":"invalid"}';
  end if;
  insert into causas.access_log(actor_id,target_id,event) values(staff.id,target.id,access_event);
  return '{"ok":true}';
exception
  when unique_violation then return '{"error":"duplicate"}';
  when invalid_text_representation or check_violation or not_null_violation or foreign_key_violation or numeric_value_out_of_range then
    return '{"error":"invalid"}';
end $$;

revoke all on function public.tribunal_causas(text,jsonb,uuid,uuid) from public, anon, authenticated;
grant execute on function public.tribunal_causas(text,jsonb,uuid,uuid) to service_role;
