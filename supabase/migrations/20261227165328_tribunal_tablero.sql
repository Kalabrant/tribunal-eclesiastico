-- El Vicario tiene un perfil independiente. Se da de alta por el operador,
-- igual que Notaría. Solo Coordinación entrega el código y gestiona su acceso.
alter table causas.profiles drop constraint profiles_role_check,
  add constraint profiles_role_check check(role in ('coordinador','notaria','asesor','vicario'));

-- Mantener los permisos y las firmas de las RPC existentes. El Vicario
-- solo usa la activación, la consulta de su perfil y el tablero.
create or replace function public.tribunal_causas(op text,data jsonb,actor uuid,session_key uuid)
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
      and user_id is null and active and role in ('asesor','notaria','vicario')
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
  if staff.role='vicario' then return '{"error":"forbidden"}'; end if;
  if op='list' then
    select coalesce(jsonb_agg(causas.case_json(t) order by t.year desc, t.protocol),'[]'::jsonb)
      into visible_cases from causas.cases t where manager or t.advisor_id=staff.id;
    if manager then
      select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'role',p.role,
        'active',p.active,'activated',p.user_id is not null) ||
        case when staff.role='coordinador' then jsonb_build_object('email',p.email) else '{}'::jsonb end
        order by p.name),'[]'::jsonb) into team
      from causas.profiles p where p.role='asesor' or (p.role in ('notaria','vicario') and staff.role='coordinador');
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
    select * into target from causas.profiles where id=(data->>'id')::uuid and role in ('asesor','notaria','vicario') for update;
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

create or replace function public.tribunal_seguimiento(op text,data jsonb,actor uuid,session_key uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  staff causas.profiles;
  target causas.cases;
  manager boolean;
  local_day date := (now() at time zone 'America/Caracas')::date;
  month_requested date;
  scope_id uuid;
  closed boolean;
  generated timestamptz;
  entries jsonb;
  selected_date date;
begin
  select * into staff from causas.profiles where user_id=actor and active for share;
  if not found or not causas.session_valid(actor,session_key,staff.email,staff.valid_after) then
    return '{"error":"forbidden"}';
  end if;
  if staff.role='vicario' then return '{"error":"forbidden"}'; end if;
  manager := staff.role in ('coordinador','notaria');
  if op in ('progress','record') then
    if op='record' and manager then return '{"error":"forbidden"}'; end if;
    -- El bloqueo impide que una reasignación simultánea deje registrar
    -- un avance usando el permiso anterior.
    select * into target from causas.cases c where c.id=(data->>'id')::uuid
      and (manager or c.advisor_id=staff.id) for share;
    if not found then return '{"error":"missing"}'; end if;
    if op='record' then
      selected_date := (data->>'date')::date;
      if target.stage='archivada' or selected_date>local_day or extract(year from selected_date)<target.year
        then return '{"error":"invalid"}'; end if;
      insert into causas.progress(case_id,author_id,activity_date,summary,next_step,due_date)
        values(target.id,staff.id,selected_date,btrim(data->>'summary'),
          nullif(btrim(data->>'nextStep'),''),(data->>'dueDate')::date);
      return '{"ok":true}';
    end if;
    select coalesce(jsonb_agg(causas.progress_json(p,'infinity') order by p.recorded_at desc,p.id),'[]'::jsonb)
      into entries from causas.progress p
      where p.case_id=target.id and (manager or p.author_id=staff.id);
    return jsonb_build_object('progress',entries);
  elsif op='review' then
    if not manager then return '{"error":"forbidden"}'; end if;
    update causas.progress set reviewer_id=staff.id,reviewed_at=clock_timestamp()
      where id=(data->>'id')::uuid and reviewer_id is null;
    if not found then
      if exists(select from causas.progress where id=(data->>'id')::uuid) then return '{"error":"stale"}'; end if;
      return '{"error":"missing"}';
    end if;
    return '{"ok":true}';
  elsif op='report' then
    if data->>'month' is null or data->>'month' !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
      return '{"error":"invalid"}';
    end if;
    month_requested := ((data->>'month')||'-01')::date;
    if month_requested>local_day then return '{"error":"invalid"}'; end if;
    scope_id := (data->>'advisorId')::uuid;
    if not manager then
      if scope_id is not null then return '{"error":"forbidden"}'; end if;
      scope_id := staff.id;
    elsif scope_id is not null and not exists(select from causas.profiles where id=scope_id and role='asesor') then
      return '{"error":"missing"}';
    end if;
    closed := month_requested < date_trunc('month',local_day::timestamp)::date;
    if closed then
      select generated_at into generated from causas.monthly_reports where month_start=month_requested;
      if not found then return '{"error":"missing"}'; end if;
    else
      generated := now();
    end if;

    -- El personal ve la cartera al corte. Incluso en el informe histórico
    -- un asesor solo ve causas aún asignadas y los avances de su autoría.
    with source as (
      select m.case_id,m.advisor_id,m.payload from causas.monthly_rows m
        where closed and m.month_start=month_requested and (scope_id is null or m.advisor_id=scope_id)
      union all
      select f.case_id,f.advisor_id,f.payload from causas.month_rows(month_requested,scope_id) f where not closed
    ), filtered as (
      select s.payload || jsonb_build_object('progress',coalesce((
        select jsonb_agg((item.entry-'_author') order by item.n)
        from jsonb_array_elements(s.payload->'progress') with ordinality item(entry,n)
        where manager or item.entry->>'_author'=staff.id::text
      ),'[]'::jsonb)) as row_data
      from source s join causas.cases c on c.id=s.case_id
      where manager or (s.advisor_id=staff.id and c.advisor_id=staff.id)
    )
    select coalesce(jsonb_agg(f.row_data order by f.row_data->>'protocol'),'[]'::jsonb)
      into entries from filtered f;
    return jsonb_build_object('month',data->>'month','closed',closed,'generatedAt',generated,'rows',entries);
  end if;
  return '{"error":"invalid"}';
exception
  when invalid_text_representation or check_violation or not_null_violation or foreign_key_violation
    or datetime_field_overflow or invalid_datetime_format then return '{"error":"invalid"}';
end $$;

revoke all on function public.tribunal_seguimiento(text,jsonb,uuid,uuid) from public,anon,authenticated;
grant execute on function public.tribunal_seguimiento(text,jsonb,uuid,uuid) to service_role;

-- Un vencimiento es una tarea interna. Se registra por separado de las
-- actuaciones para que cumplirla no altere la etapa ni el reloj de inactividad.
create table causas.deadlines (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references causas.cases(id),
  created_by uuid not null references causas.profiles(id),
  progress_id uuid unique references causas.progress(id),
  title text not null check(length(btrim(title)) between 1 and 200),
  due_date date not null,
  created_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  completed_by uuid references causas.profiles(id),
  check ((completed_at is null) = (completed_by is null))
);
create index deadlines_case_due on causas.deadlines(case_id,due_date);
create index deadlines_creator on causas.deadlines(created_by);
create index deadlines_finisher on causas.deadlines(completed_by);
alter table causas.deadlines enable row level security;
revoke all on causas.deadlines from public,anon,authenticated,service_role;
grant select,insert,update(completed_at,completed_by) on causas.deadlines to service_role;

-- Una gestión con próximo paso fechado crea exactamente una tarea en la misma
-- transacción. Cargar también las tareas fechadas anteriores a esta migración.
create function causas.schedule_progress() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  insert into causas.deadlines(case_id,created_by,progress_id,title,due_date,created_at)
    values(new.case_id,new.author_id,new.id,new.next_step,new.due_date,new.recorded_at);
  return new;
end $$;
revoke all on function causas.schedule_progress() from public,anon,authenticated;
grant execute on function causas.schedule_progress() to service_role;
create trigger schedule_progress after insert on causas.progress
  for each row when (new.due_date is not null) execute function causas.schedule_progress();

insert into causas.deadlines(case_id,created_by,progress_id,title,due_date,created_at)
  select case_id,author_id,id,next_step,due_date,recorded_at
  from causas.progress where due_date is not null
  on conflict (progress_id) do nothing;

-- El cómputo usa meses de calendario en Maracaibo. Un aviso nunca resuelve,
-- archiva ni declara perimida una causa.
create function public.tribunal_tablero(op text,data jsonb,actor uuid,session_key uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  staff causas.profiles;
  target causas.cases;
  task causas.deadlines;
  today date := (now() at time zone 'America/Caracas')::date;
  rows_data jsonb;
  is_advisor boolean;
  target_id uuid;
begin
  select * into staff from causas.profiles where user_id=actor and active for share;
  if not found or not causas.session_valid(actor,session_key,staff.email,staff.valid_after) then
    return '{"error":"forbidden"}';
  end if;
  if staff.role not in ('asesor','notaria','coordinador','vicario') then return '{"error":"forbidden"}'; end if;
  is_advisor := staff.role='asesor';
  if op='monitor' then
    with visible as (
      select c.id,c.protocol,c.title,c.stage,c.advisor_id,a.name as advisor_name,
        -- La primera carga es solo una fecha de referencia si todavía no
        -- se conoce una actuación. Un cambio de asesor no reinicia el plazo.
        coalesce(greatest(p.last_step,h.last_stage),(c.created_at at time zone 'America/Caracas')::date) as last_day,
        p.last_step is null and h.last_stage is null as registration_only, p.pending_reviews
      from causas.cases c
      left join causas.profiles a on a.id=c.advisor_id
      cross join lateral (
        select max(x.activity_date) as last_step,
          count(*) filter(where x.reviewed_at is null and (not is_advisor or x.author_id=staff.id)) as pending_reviews
        from causas.progress x where x.case_id=c.id
      ) p
      cross join lateral (
        select max((e.recorded_at at time zone 'America/Caracas')::date) as last_stage
        from causas.history e join causas.history prev
          on prev.case_id=e.case_id and prev.revision=e.revision-1
        where e.case_id=c.id and e.stage<>prev.stage
      ) h
      where c.stage<>'archivada' and (not is_advisor or c.advisor_id=staff.id)
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',v.id,'protocol',v.protocol,'title',v.title,'stage',v.stage,
      'advisorId',v.advisor_id,'advisorName',v.advisor_name,
      'lastActivity',v.last_day,'registrationOnly',v.registration_only,
      'daysInactive',today-v.last_day,'pendingReviews',v.pending_reviews,
      'inactivity',case
        when today>=v.last_day+interval '6 months' then '6m'
        when today>=v.last_day+interval '5 months' then '5m'
        when today>=v.last_day+interval '3 months' then '3m'
        when today-v.last_day>=30 then '30d' end,
      'deadlines',coalesce((
        select jsonb_agg(jsonb_build_object(
          'id',d.id,'title',d.title,'dueDate',d.due_date,'daysLeft',d.due_date-today)
          order by d.due_date,d.created_at,d.id)
        from causas.deadlines d join causas.profiles origin on origin.id=d.created_by
        where d.case_id=v.id and d.completed_at is null
          and (not is_advisor or origin.role<>'asesor' or d.created_by=staff.id)
      ),'[]'::jsonb)
    ) order by v.protocol),'[]'::jsonb) into rows_data from visible v;
    return jsonb_build_object('today',today,'rows',rows_data);
  end if;

  if staff.role='vicario' then return '{"error":"forbidden"}'; end if;
  if op='add_deadline' then
    target_id := (data->>'id')::uuid;
  elsif op='complete' then
    select d.case_id into target_id from causas.deadlines d where d.id=(data->>'id')::uuid;
  else
    return '{"error":"invalid"}';
  end if;

  -- El mismo bloqueo que para los avances impide escribir si otra sesión
  -- acaba de archivar o reasignar la causa.
  select * into target from causas.cases c where c.id=target_id
    and (not is_advisor or c.advisor_id=staff.id) for share;
  if not found then return '{"error":"missing"}'; end if;
  if target.stage='archivada' then return '{"error":"invalid"}'; end if;
  if op='add_deadline' then
    if extract(year from (data->>'dueDate')::date)<target.year then return '{"error":"invalid"}'; end if;
    insert into causas.deadlines(case_id,created_by,title,due_date)
      values(target.id,staff.id,btrim(data->>'title'),(data->>'dueDate')::date);
    return '{"ok":true}';
  end if;
  select d.* into task from causas.deadlines d join causas.profiles origin on origin.id=d.created_by
    where d.id=(data->>'id')::uuid and d.case_id=target.id
      and (not is_advisor or origin.role<>'asesor' or d.created_by=staff.id) for update of d;
  if not found then return '{"error":"missing"}'; end if;
  if task.completed_at is not null then return '{"error":"stale"}'; end if;
  update causas.deadlines set completed_at=clock_timestamp(),completed_by=staff.id where id=task.id;
  return '{"ok":true}';
exception
  when invalid_text_representation or check_violation or not_null_violation or foreign_key_violation
    or datetime_field_overflow or invalid_datetime_format then return '{"error":"invalid"}';
end $$;

revoke all on function public.tribunal_tablero(text,jsonb,uuid,uuid) from public,anon,authenticated;
grant execute on function public.tribunal_tablero(text,jsonb,uuid,uuid) to service_role;
