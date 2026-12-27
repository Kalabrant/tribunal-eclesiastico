-- Avances y cortes mensuales. Las tablas son privadas y las consultas se
-- autorizan contra la sesión y la asignación actuales, incluso para meses cerrados.
create table causas.progress (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references causas.cases(id),
  author_id uuid not null references causas.profiles(id),
  activity_date date not null,
  summary text not null check(length(btrim(summary)) between 3 and 800),
  next_step text check(length(btrim(next_step)) between 1 and 200),
  due_date date check(due_date is null or (due_date >= activity_date and next_step is not null)),
  recorded_at timestamptz not null default clock_timestamp(),
  reviewed_at timestamptz,
  reviewer_id uuid references causas.profiles(id),
  check ((reviewed_at is null) = (reviewer_id is null))
);
create index progress_by_case on causas.progress(case_id,recorded_at desc);
create index progress_by_author on causas.progress(author_id,recorded_at desc);
create index progress_by_reviewer on causas.progress(reviewer_id);
create index case_events_by_time on causas.history(case_id,recorded_at desc,revision desc);

create table causas.report_calendar (
  singleton boolean primary key default true check(singleton),
  first_month date not null check (extract(day from first_month)=1)
);
insert into causas.report_calendar(first_month)
  values(date_trunc('month',now() at time zone 'America/Caracas')::date);
create table causas.monthly_reports (
  month_start date primary key check(extract(day from month_start)=1),
  generated_at timestamptz not null default clock_timestamp()
);
create table causas.monthly_rows (
  month_start date not null references causas.monthly_reports(month_start),
  case_id uuid not null references causas.cases(id),
  advisor_id uuid references causas.profiles(id),
  payload jsonb not null,
  primary key (month_start,case_id)
);
create index monthly_cases on causas.monthly_rows(case_id);
create index monthly_advisors on causas.monthly_rows(advisor_id,month_start);

alter table causas.progress enable row level security;
alter table causas.report_calendar enable row level security;
alter table causas.monthly_reports enable row level security;
alter table causas.monthly_rows enable row level security;
revoke all on causas.progress, causas.report_calendar, causas.monthly_reports, causas.monthly_rows
  from public, anon, authenticated, service_role;
grant select,insert,update(reviewed_at,reviewer_id) on causas.progress to service_role;
grant select on causas.monthly_reports,causas.monthly_rows to service_role;

-- La fecha de la gestión es informativa. El mes se determina por la fecha real
-- de registro. Una revisión posterior al corte no altera el informe original.
create function causas.progress_json(p causas.progress, cutoff timestamptz)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id',p.id, 'date',p.activity_date, 'summary',p.summary, 'nextStep',p.next_step,
    'dueDate',p.due_date, 'authorName',a.name, 'recordedAt',p.recorded_at,
    'reviewedAt',case when p.reviewed_at < cutoff then p.reviewed_at end,
    'reviewerName',case when p.reviewed_at < cutoff then r.name end)
  from causas.profiles a left join causas.profiles r on r.id=p.reviewer_id
  where a.id=p.author_id
$$;

-- Se reconstruyen la etapa y la asignación al último instante del mes.
-- El historial guarda cada cambio con el asesor resultante y su revisión.
create function causas.month_rows(month_start date, advisor_filter uuid)
returns table(case_id uuid, advisor_id uuid, payload jsonb)
language sql stable security invoker set search_path = '' as $$
  with bounds as (
    select month_start::timestamp at time zone 'America/Caracas' as first_at,
      (month_start+interval '1 month') at time zone 'America/Caracas' as end_at
  )
  select c.id,h.to_id,jsonb_build_object(
    'id',c.id,'protocol',c.protocol,'title',c.title,'year',c.year,
    'stage',h.stage,'advisorId',h.to_id,'advisorName',a.name,
    'progress',coalesce((
      select jsonb_agg(causas.progress_json(p,b.end_at) || jsonb_build_object('_author',p.author_id)
        order by p.recorded_at desc,p.id)
      from causas.progress p
      where p.case_id=c.id and p.recorded_at>=b.first_at and p.recorded_at<b.end_at
    ),'[]'::jsonb)
  )
  from causas.cases c cross join bounds b
  join lateral (
    select e.to_id,e.stage from causas.history e
    where e.case_id=c.id and e.recorded_at<b.end_at
    order by e.recorded_at desc,e.revision desc limit 1
  ) h on true
  left join causas.profiles a on a.id=h.to_id
  where (advisor_filter is null or h.to_id=advisor_filter)
    and (h.stage<>'archivada' or exists (
      -- Mover una carpeta que ya estaba archivada no es un nuevo cierre.
      select from causas.history e left join causas.history prev
        on prev.case_id=e.case_id and prev.revision=e.revision-1
      where e.case_id=c.id and e.recorded_at>=b.first_at and e.recorded_at<b.end_at
        and e.stage='archivada' and prev.stage is distinct from 'archivada'
    ))
$$;

-- Solo el propietario del trabajo de cron tiene permisos para generar cierres.
-- Insertar la cabecera y todas sus filas es una única transacción idempotente.
create function causas.close_month(month_start date)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if month_start is null or extract(day from month_start)<>1 or
    month_start >= date_trunc('month',now() at time zone 'America/Caracas')::date then
    return false;
  end if;
  insert into causas.monthly_reports(month_start) values ($1) on conflict do nothing;
  if not found then return false; end if;
  insert into causas.monthly_rows(month_start,case_id,advisor_id,payload)
    select $1,r.case_id,r.advisor_id,r.payload from causas.month_rows($1,null) r;
  return true;
end $$;

create function causas.close_pending_months()
returns void language plpgsql security invoker set search_path = '' as $$
declare m date;
begin
  for m in
    select s.d::date from causas.report_calendar cfg
    cross join lateral generate_series(cfg.first_month::timestamp,
      date_trunc('month',now() at time zone 'America/Caracas')-interval '1 month',interval '1 month') s(d)
    where not exists (select from causas.monthly_reports r where r.month_start=s.d::date)
    order by s.d
  loop
    perform causas.close_month(m);
  end loop;
end $$;

revoke all on function causas.close_month(date), causas.close_pending_months(),
  causas.progress_json(causas.progress,timestamptz), causas.month_rows(date,uuid)
  from public,anon,authenticated,service_role;
grant execute on function causas.progress_json(causas.progress,timestamptz),causas.month_rows(date,uuid) to service_role;
-- 04:05 UTC es 00:05 en Maracaibo. La ejecución diaria recupera días perdidos.
select cron.schedule('tribunal_cierre_causas','5 4 * * *','select causas.close_pending_months()');

create function public.tribunal_seguimiento(op text,data jsonb,actor uuid,session_key uuid)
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
